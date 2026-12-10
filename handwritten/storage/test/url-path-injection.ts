// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import assert from 'assert';
import {describe, it, beforeEach, afterEach} from 'mocha';
import * as sinon from 'sinon';
import {GaxiosResponse} from 'gaxios';
import {PassThroughClient} from 'google-auth-library';
import {Bucket, File, HmacKey, Notification, Storage} from '../src/index.js';
import {
  BaseMetadata,
  ServiceObject,
} from '../src/nodejs-common/service-object.js';

const API_ORIGIN = 'https://storage.googleapis.com';
const DEFAULT_PROJECT_ID = 'my-project';

type ServiceObjectMethod = 'getMetadata' | 'setMetadata' | 'delete';
type NotificationMethod = 'getMetadata' | 'delete';

const ALL_METHODS: readonly ServiceObjectMethod[] = [
  'getMetadata',
  'setMetadata',
  'delete',
];

const NOTIFICATION_METHODS: readonly NotificationMethod[] = [
  'getMetadata',
  'delete',
];

const ENCODED_DELIMITERS_AND_TRAVERSALS = [
  'foo/bar',
  'id?alt=json',
  'id#frag',
  '../other-path',
] as const;

const DOT_ONLY_SEGMENTS = ['.', '..'] as const;

describe('URL path-injection and encoding', () => {
  let sandbox: sinon.SinonSandbox;
  let originalEmulatorHost: string | undefined;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    originalEmulatorHost = process.env.STORAGE_EMULATOR_HOST;
    delete process.env.STORAGE_EMULATOR_HOST;
  });

  afterEach(() => {
    sandbox.restore();
    if (originalEmulatorHost === undefined) {
      delete process.env.STORAGE_EMULATOR_HOST;
    } else {
      process.env.STORAGE_EMULATOR_HOST = originalEmulatorHost;
    }
  });

  function createStubbedStorage(projectId: string = DEFAULT_PROJECT_ID): {
    storage: Storage;
    requestStub: sinon.SinonStub;
  } {
    const storage = new Storage({
      projectId,
      authClient: new PassThroughClient(),
    });
    const requestStub = sandbox
      .stub(storage.storageTransport.authClient, 'request')
      .resolves({
        data: {},
        headers: new Headers(),
        status: 200,
        statusText: 'OK',
      } as unknown as GaxiosResponse);
    sandbox
      .stub(storage.storageTransport.authClient, 'getProjectId')
      .resolves(projectId);
    return {storage, requestStub};
  }

  function invokeMethod(
    target: {
      getMetadata: () => Promise<unknown>;
      setMetadata?: (metadata: Record<string, unknown>) => Promise<unknown>;
      delete: () => Promise<unknown>;
    },
    method: ServiceObjectMethod,
  ): Promise<unknown> {
    if (method === 'getMetadata') {
      return target.getMetadata();
    }
    if (method === 'setMetadata') {
      return target.setMetadata!({});
    }
    return target.delete();
  }

  function getObservedRequestUrl(requestStub: sinon.SinonStub): string {
    assert.strictEqual(
      requestStub.calledOnce,
      true,
      'Expected authClient.request to be called once',
    );
    return String(requestStub.firstCall.args[0].url);
  }

  async function assertRejectedBeforeRequest(
    action: () => unknown | Promise<unknown>,
    requestStub: sinon.SinonStub,
  ): Promise<void> {
    let thrown: unknown;
    try {
      await action();
    } catch (err) {
      thrown = err;
    }

    if (!thrown) {
      const observedUrl = requestStub.called
        ? String(requestStub.firstCall.args[0].url)
        : '<no request sent>';
      assert.fail(
        `Expected identifier to be rejected before constructing REST path, but request succeeded with requestUrl: ${observedUrl}`,
      );
    }

    assert.strictEqual(
      requestStub.called,
      false,
      `Expected no request to be sent when identifier is rejected, but saw requestUrl: ${
        requestStub.called ? String(requestStub.firstCall.args[0].url) : ''
      }`,
    );
  }

  describe('ServiceObject', () => {
    describe('direct id', () => {
      for (const method of ALL_METHODS) {
        describe(method, () => {
          for (const id of ENCODED_DELIMITERS_AND_TRAVERSALS) {
            it(`should percent-encode id "${id}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const serviceObject = new ServiceObject<unknown, BaseMetadata>({
                baseUrl: '/storage/v1/b',
                id,
                parent: {},
                storageTransport: storage.storageTransport,
              });

              await invokeMethod(serviceObject, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/b/${encodeURIComponent(id)}`,
              );
            });
          }

          for (const dotId of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only id "${dotId}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const serviceObject = new ServiceObject<unknown, BaseMetadata>({
                  baseUrl: '/storage/v1/b',
                  id: dotId,
                  parent: {},
                  storageTransport: storage.storageTransport,
                });
                await invokeMethod(serviceObject, method);
              }, requestStub);
            });
          }

          it('should reject empty string id "" before constructing REST path', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const serviceObject = new ServiceObject<unknown, BaseMetadata>({
                baseUrl: '/storage/v1/b',
                id: '',
                parent: {},
                storageTransport: storage.storageTransport,
              });
              await invokeMethod(serviceObject, method);
            }, requestStub);
          });
        });
      }
    });

    describe('parent Bucket id/name', () => {
      for (const method of ALL_METHODS) {
        describe(method, () => {
          for (const bucketName of ENCODED_DELIMITERS_AND_TRAVERSALS) {
            it(`should percent-encode parent bucket id "${bucketName}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const parentBucket = storage.bucket(bucketName);
              const childObject = new ServiceObject<unknown, BaseMetadata>({
                baseUrl: '/notificationConfigs',
                id: '1',
                parent: parentBucket,
                storageTransport: storage.storageTransport,
              });

              await invokeMethod(childObject, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/b/${encodeURIComponent(bucketName)}/notificationConfigs/1`,
              );
            });
          }

          for (const dotBucket of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only parent bucket id "${dotBucket}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const parentBucket = storage.bucket(dotBucket);
                const childObject = new ServiceObject<unknown, BaseMetadata>({
                  baseUrl: '/notificationConfigs',
                  id: '1',
                  parent: parentBucket,
                  storageTransport: storage.storageTransport,
                });
                await invokeMethod(childObject, method);
              }, requestStub);
            });
          }

          it('should reject empty parent bucket id "" before constructing REST path', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const parentBucket = new Bucket(storage, '');
              const childObject = new ServiceObject<unknown, BaseMetadata>({
                baseUrl: '/notificationConfigs',
                id: '1',
                parent: parentBucket,
                storageTransport: storage.storageTransport,
              });
              await invokeMethod(childObject, method);
            }, requestStub);
          });
        });
      }
    });
  });

  describe('Bucket', () => {
    for (const method of ALL_METHODS) {
      describe(method, () => {
        for (const bucketName of ENCODED_DELIMITERS_AND_TRAVERSALS) {
          it(`should percent-encode bucket name "${bucketName}"`, async () => {
            const {storage, requestStub} = createStubbedStorage();
            const bucket = storage.bucket(bucketName);

            await invokeMethod(bucket, method);

            const requestUrl = getObservedRequestUrl(requestStub);
            assert.strictEqual(
              requestUrl,
              `${API_ORIGIN}/storage/v1/b/${encodeURIComponent(bucketName)}`,
            );
          });
        }

        for (const dotName of DOT_ONLY_SEGMENTS) {
          it(`should reject dot-only bucket name "${dotName}" before constructing REST path`, async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const bucket = storage.bucket(dotName);
              await invokeMethod(bucket, method);
            }, requestStub);
          });
        }

        it('should reject empty bucket name "" via storage.bucket("")', async () => {
          const {storage, requestStub} = createStubbedStorage();
          await assertRejectedBeforeRequest(async () => {
            const bucket = storage.bucket('');
            await invokeMethod(bucket, method);
          }, requestStub);
        });

        it('should reject empty bucket name "" via new Bucket(storage, "")', async () => {
          const {storage, requestStub} = createStubbedStorage();
          await assertRejectedBeforeRequest(async () => {
            const bucket = new Bucket(storage, '');
            await invokeMethod(bucket, method);
          }, requestStub);
        });

        it('should reject bucket name normalizing to empty string via storage.bucket("gs://")', async () => {
          const {storage, requestStub} = createStubbedStorage();
          await assertRejectedBeforeRequest(async () => {
            const bucket = storage.bucket('gs://');
            await invokeMethod(bucket, method);
          }, requestStub);
        });
      });
    }
  });

  describe('Notification', () => {
    it('does not expose setMetadata on Notification instances', () => {
      const {storage} = createStubbedStorage();
      const notification = storage.bucket('my-bucket').notification('1');
      assert.strictEqual(
        (notification as unknown as Record<string, unknown>).setMetadata,
        undefined,
      );
    });

    describe('notification id', () => {
      const notificationEncodedInputs = [
        ...ENCODED_DELIMITERS_AND_TRAVERSALS,
        '../acl?alt=json',
      ] as const;

      for (const method of NOTIFICATION_METHODS) {
        describe(method, () => {
          for (const notificationId of notificationEncodedInputs) {
            it(`should percent-encode notification id "${notificationId}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const notification = storage
                .bucket('my-bucket')
                .notification(notificationId);

              await invokeMethod(notification, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/b/my-bucket/notificationConfigs/${encodeURIComponent(notificationId)}`,
              );
            });
          }

          for (const dotId of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only notification id "${dotId}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const notification = storage
                  .bucket('my-bucket')
                  .notification(dotId);
                await invokeMethod(notification, method);
              }, requestStub);
            });
          }

          it('should reject empty notification id "" via bucket.notification("")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const notification = storage.bucket('my-bucket').notification('');
              await invokeMethod(notification, method);
            }, requestStub);
          });

          it('should reject empty notification id "" via new Notification(bucket, "")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const bucket = storage.bucket('my-bucket');
              const notification = new Notification(bucket, '');
              await invokeMethod(notification, method);
            }, requestStub);
          });
        });
      }
    });

    describe('parent bucket id', () => {
      for (const method of NOTIFICATION_METHODS) {
        describe(method, () => {
          for (const bucketName of ENCODED_DELIMITERS_AND_TRAVERSALS) {
            it(`should percent-encode parent bucket id "${bucketName}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const notification = storage.bucket(bucketName).notification('1');

              await invokeMethod(notification, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/b/${encodeURIComponent(bucketName)}/notificationConfigs/1`,
              );
            });
          }

          for (const dotBucket of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only parent bucket id "${dotBucket}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const notification = storage
                  .bucket(dotBucket)
                  .notification('1');
                await invokeMethod(notification, method);
              }, requestStub);
            });
          }

          it('should reject empty parent bucket id "" via new Bucket(storage, "").notification("1")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const notification = new Bucket(storage, '').notification('1');
              await invokeMethod(notification, method);
            }, requestStub);
          });

          it('should reject parent bucket id normalizing to empty string via storage.bucket("gs://").notification("1")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const notification = storage.bucket('gs://').notification('1');
              await invokeMethod(notification, method);
            }, requestStub);
          });
        });
      }
    });
  });

  describe('HmacKey', () => {
    describe('accessId', () => {
      for (const method of ALL_METHODS) {
        describe(method, () => {
          for (const accessId of ENCODED_DELIMITERS_AND_TRAVERSALS) {
            it(`should percent-encode accessId "${accessId}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const hmacKey = storage.hmacKey(accessId);

              await invokeMethod(hmacKey, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/projects/${DEFAULT_PROJECT_ID}/hmacKeys/${encodeURIComponent(accessId)}`,
              );
            });
          }

          for (const dotId of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only accessId "${dotId}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const hmacKey = storage.hmacKey(dotId);
                await invokeMethod(hmacKey, method);
              }, requestStub);
            });
          }

          it('should reject empty accessId "" via storage.hmacKey("")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const hmacKey = storage.hmacKey('');
              await invokeMethod(hmacKey, method);
            }, requestStub);
          });

          it('should reject empty accessId "" via new HmacKey(storage, "")', async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const hmacKey = new HmacKey(storage, '');
              await invokeMethod(hmacKey, method);
            }, requestStub);
          });
        });
      }
    });

    describe('projectId', () => {
      for (const method of ALL_METHODS) {
        describe(method, () => {
          for (const projectId of ENCODED_DELIMITERS_AND_TRAVERSALS) {
            it(`should percent-encode projectId "${projectId}"`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              const hmacKey = storage.hmacKey('access-id', {projectId});

              await invokeMethod(hmacKey, method);

              const requestUrl = getObservedRequestUrl(requestStub);
              assert.strictEqual(
                requestUrl,
                `${API_ORIGIN}/storage/v1/projects/${encodeURIComponent(projectId)}/hmacKeys/access-id`,
              );
            });
          }

          for (const dotProjectId of DOT_ONLY_SEGMENTS) {
            it(`should reject dot-only projectId "${dotProjectId}" before constructing REST path`, async () => {
              const {storage, requestStub} = createStubbedStorage();
              await assertRejectedBeforeRequest(async () => {
                const hmacKey = storage.hmacKey('access-id', {
                  projectId: dotProjectId,
                });
                await invokeMethod(hmacKey, method);
              }, requestStub);
            });
          }

          it('should reject empty projectId "" before constructing REST path', async () => {
            const {storage, requestStub} = createStubbedStorage('');
            await assertRejectedBeforeRequest(async () => {
              const hmacKey = storage.hmacKey('access-id', {projectId: ''});
              await invokeMethod(hmacKey, method);
            }, requestStub);
          });
        });
      }
    });
  });

  describe('File (non-double-encoding and validation)', () => {
    for (const method of ALL_METHODS) {
      describe(method, () => {
        for (const fileName of ['dir/file.txt', '/name', 'a%2Fb']) {
          it(`should preserve single encoding for file name "${fileName}"`, async () => {
            const {storage, requestStub} = createStubbedStorage();
            const file = storage.bucket('my-bucket').file(fileName);

            assert.strictEqual(file.id, encodeURIComponent(fileName));
            await invokeMethod(file, method);

            const requestUrl = getObservedRequestUrl(requestStub);
            assert.strictEqual(
              requestUrl,
              `${API_ORIGIN}/storage/v1/b/my-bucket/o/${encodeURIComponent(fileName)}`,
            );
          });
        }

        it('should encode malicious parent bucket name without double-encoding file name', async () => {
          const {storage, requestStub} = createStubbedStorage();
          const file = storage.bucket('../other-path').file('dir/file.txt');

          await invokeMethod(file, method);

          const requestUrl = getObservedRequestUrl(requestStub);
          assert.strictEqual(
            requestUrl,
            `${API_ORIGIN}/storage/v1/b/${encodeURIComponent('../other-path')}/o/${encodeURIComponent('dir/file.txt')}`,
          );
        });

        for (const invalidName of ['.', '..', '']) {
          it(`should reject invalid file name "${invalidName}" before constructing REST path`, async () => {
            const {storage, requestStub} = createStubbedStorage();
            await assertRejectedBeforeRequest(async () => {
              const file = new File(storage.bucket('my-bucket'), invalidName);
              await invokeMethod(file, method);
            }, requestStub);
          });
        }
      });
    }
  });

  describe('Sibling methods and Channel compatibility', () => {
    it('should encode and validate identifiers via ServiceObject#get and #exists', async () => {
      const {storage, requestStub} = createStubbedStorage();
      const obj = new ServiceObject<unknown, BaseMetadata>({
        baseUrl: '/storage/v1/b',
        id: '../other-path',
        parent: {},
        storageTransport: storage.storageTransport,
      });

      await obj.get();
      assert.strictEqual(
        getObservedRequestUrl(requestStub),
        `${API_ORIGIN}/storage/v1/b/${encodeURIComponent('../other-path')}`,
      );

      requestStub.resetHistory();
      await obj.exists();
      assert.strictEqual(
        getObservedRequestUrl(requestStub),
        `${API_ORIGIN}/storage/v1/b/${encodeURIComponent('../other-path')}`,
      );

      const dotObj = new ServiceObject<unknown, BaseMetadata>({
        baseUrl: '/storage/v1/b',
        id: '..',
        parent: {},
        storageTransport: storage.storageTransport,
      });
      requestStub.resetHistory();
      await assertRejectedBeforeRequest(() => dotObj.get(), requestStub);
      await assertRejectedBeforeRequest(() => dotObj.exists(), requestStub);
    });

    it('should percent-encode bucket name across Bucket sibling REST methods', async () => {
      const bucketName = '../other-path';
      const encodedBucket = encodeURIComponent(bucketName);

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage.bucket(bucketName).getFiles();
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/o`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage.bucket(bucketName).getNotifications();
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/notificationConfigs`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        requestStub.resolves({
          data: {id: '1'},
          headers: new Headers(),
          status: 200,
          statusText: 'OK',
        } as unknown as GaxiosResponse);
        await storage.bucket(bucketName).createNotification('my-topic');
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/notificationConfigs`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        requestStub.resolves({
          data: {id: 'chan-1', resourceId: 'res-1'},
          headers: new Headers(),
          status: 200,
          statusText: 'OK',
        } as unknown as GaxiosResponse);
        await storage
          .bucket(bucketName)
          .createChannel('chan-1', {address: 'https://example.com'});
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/o/watch`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage.bucket(bucketName).lock(1);
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/lockRetentionPolicy`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage.bucket(bucketName).restore({generation: '1'});
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/restore`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage
          .bucket(bucketName)
          .combine(['a.txt', 'b.txt'], 'dest.txt');
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/b/${encodedBucket}/o/dest.txt/compose`,
        );
      }
    });

    it('should validate and encode projectId in Storage HMAC and serviceAccount methods', async () => {
      const maliciousProjectId = '../other-path';
      const encodedProjectId = encodeURIComponent(maliciousProjectId);

      {
        const {storage, requestStub} = createStubbedStorage();
        requestStub.resolves({
          data: {
            secret: 'sec',
            metadata: {accessId: 'aid', projectId: DEFAULT_PROJECT_ID},
          },
          headers: new Headers(),
          status: 200,
          statusText: 'OK',
        } as unknown as GaxiosResponse);
        await storage.createHmacKey('sa@example.com', {
          projectId: maliciousProjectId,
        });
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/projects/${encodedProjectId}/hmacKeys`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage();
        await storage.getHmacKeys({projectId: maliciousProjectId});
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/projects/${encodedProjectId}/hmacKeys`,
        );
      }

      {
        const {storage, requestStub} = createStubbedStorage(maliciousProjectId);
        await storage.getServiceAccount();
        assert.strictEqual(
          getObservedRequestUrl(requestStub),
          `${API_ORIGIN}/storage/v1/projects/${encodedProjectId}/serviceAccount`,
        );
      }

      for (const badProjectId of ['.', '..', '']) {
        const {storage, requestStub} = createStubbedStorage(badProjectId);
        await assertRejectedBeforeRequest(
          () =>
            storage.createHmacKey('sa@example.com', {projectId: badProjectId}),
          requestStub,
        );
        await assertRejectedBeforeRequest(
          () => storage.getHmacKeys({projectId: badProjectId}),
          requestStub,
        );
        await assertRejectedBeforeRequest(
          () => storage.getServiceAccount(),
          requestStub,
        );
      }
    });

    it('should keep Channel instantiation and stop() working with empty ServiceObject id', async () => {
      const {storage, requestStub} = createStubbedStorage();
      const channel = storage.channel('channel-id', 'resource-id');

      await channel.stop();

      assert.strictEqual(
        getObservedRequestUrl(requestStub),
        `${API_ORIGIN}/storage/v1/channels/stop`,
      );
    });
  });
});
