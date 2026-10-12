import { describe, expect, it } from 'vitest';
import { defaultOrganizationRunCap, envPortRange, loadWorkerEnv, maxEnvironmentsPerOrganization, workerPoolSize } from './env.ts';

/** Phase 6 worker configuration (REQ-39, REQ-79, REQ-86, REQ-128; AC-11, AC-19). */
const base = { DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company' };

describe('Phase 6 worker env', () => {
  it('applies the defaults', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).toMatchObject({
      WORKER_DEPLOY_DRIVER: 'fake',
      WORKER_DEPLOY_QUEUE: 'deployments',
      WORKER_ENV_PORT_RANGE: '20000-20999',
      WORKER_RESERVED_PORTS: [],
      WORKER_PLATFORM_COOKIE_NAMES: ['aico_session'],
      WORKER_MAX_RUNNING_ENVIRONMENTS: 6,
      WORKER_DEPLOY_CONCURRENCY: 2,
      WORKER_RELEASE_RUN_TIMEOUT_SECONDS: 3600,
      WORKER_ENV_HEALTH_INTERVAL_MS: 60_000,
      WORKER_RELEASE_IMAGE_RETENTION: 3,
      WORKER_FAKE_DEPLOY: 'healthy',
    });
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'development' }).WORKER_DEPLOY_DRIVER).toBe('podman');
    expect(envPortRange(loadWorkerEnv(base))).toEqual({ from: 20000, to: 20999 });
  });

  it('bounds the release run deadline to 300-14400 s (AC-11)', () => {
    expect(loadWorkerEnv({ ...base, WORKER_RELEASE_RUN_TIMEOUT_SECONDS: '14400' }).WORKER_RELEASE_RUN_TIMEOUT_SECONDS).toBe(14_400);
    expect(() => loadWorkerEnv({ ...base, WORKER_RELEASE_RUN_TIMEOUT_SECONDS: '299' })).toThrow(/WORKER_RELEASE_RUN_TIMEOUT_SECONDS/);
    expect(() => loadWorkerEnv({ ...base, WORKER_RELEASE_RUN_TIMEOUT_SECONDS: '14401' })).toThrow(/WORKER_RELEASE_RUN_TIMEOUT_SECONDS/);
  });

  it('refuses port ranges that touch platform ports, the health or database port, or leave the 1024-32767 band (AC-19)', () => {
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: '3990-4010' })).toThrow(/contains 4000/);
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: '32000-33000' })).toThrow(/1024-32767/);
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: '20000-20100', WORKER_HEALTH_PORT: '20050' })).toThrow(/contains 20050 \(WORKER_HEALTH_PORT\)/);
    expect(() => loadWorkerEnv({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:20010/db', WORKER_ENV_PORT_RANGE: '20000-20100' })).toThrow(/DATABASE_URL/);
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: 'lots' })).toThrow(/WORKER_ENV_PORT_RANGE/);
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: '20000-20000', WORKER_RESERVED_PORTS: '20000' })).toThrow(/WORKER_RESERVED_PORTS/);
    expect(loadWorkerEnv({ ...base, WORKER_ENV_PORT_RANGE: '20900-20999', WORKER_RESERVED_PORTS: '20900, 20901' }).WORKER_RESERVED_PORTS).toEqual([20900, 20901]);
  });

  it('validates queues, cookie names and limits', () => {
    expect(loadWorkerEnv({ ...base, WORKER_DEPLOY_QUEUE: 'deploy-e2e_1' }).WORKER_DEPLOY_QUEUE).toBe('deploy-e2e_1');
    expect(() => loadWorkerEnv({ ...base, WORKER_DEPLOY_QUEUE: 'Bad Queue' })).toThrow(/WORKER_DEPLOY_QUEUE/);
    expect(loadWorkerEnv({ ...base, WORKER_PLATFORM_COOKIE_NAMES: 'aico_session,other' }).WORKER_PLATFORM_COOKIE_NAMES).toEqual(['aico_session', 'other']);
    expect(() => loadWorkerEnv({ ...base, WORKER_PLATFORM_COOKIE_NAMES: 'a;b' })).toThrow(/WORKER_PLATFORM_COOKIE_NAMES/);
    expect(() => loadWorkerEnv({ ...base, WORKER_MAX_RUNNING_ENVIRONMENTS: '51' })).toThrow(/WORKER_MAX_RUNNING_ENVIRONMENTS/);
    expect(() => loadWorkerEnv({ ...base, WORKER_DEPLOY_CONCURRENCY: '5' })).toThrow(/WORKER_DEPLOY_CONCURRENCY/);
    expect(() => loadWorkerEnv({ ...base, WORKER_ENV_HEALTH_INTERVAL_MS: '4999' })).toThrow(/WORKER_ENV_HEALTH_INTERVAL_MS/);
    expect(() => loadWorkerEnv({ ...base, WORKER_RELEASE_IMAGE_RETENTION: '0' })).toThrow(/WORKER_RELEASE_IMAGE_RETENTION/);
  });

  it('refuses the fake deployment driver in production and the fake knob without it', () => {
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'production', WORKER_MODEL_TRANSPORT: 'claude-cli', WORKER_DEPLOY_DRIVER: 'fake' })).toThrow(/WORKER_DEPLOY_DRIVER/);
    expect(() => loadWorkerEnv({ ...base, WORKER_DEPLOY_DRIVER: 'podman', WORKER_FAKE_DEPLOY: 'unhealthy' })).toThrow(/WORKER_FAKE_DEPLOY/);
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_FAKE_DEPLOY: 'smoke_fail' }).WORKER_FAKE_DEPLOY).toBe('smoke_fail');
  });

  it('runs two deploy operations at once by default, and sizes the pool for them (F4)', () => {
    const env = loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2' });
    expect(env.WORKER_DEPLOY_CONCURRENCY).toBe(2);
    expect(workerPoolSize(env)).toBe(2 + 2 + 2 + 1 + 4);
    expect(workerPoolSize({ WORKER_CONCURRENCY: 2 })).toBe(11);
  });

  it('caps organizations without their own run cap at half the worker, rounded up (S6-3)', () => {
    expect(defaultOrganizationRunCap(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '1' }))).toBe(1);
    expect(defaultOrganizationRunCap(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '2' }))).toBe(1);
    expect(defaultOrganizationRunCap(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '5' }))).toBe(3);
    expect(defaultOrganizationRunCap(loadWorkerEnv({ ...base, WORKER_CONCURRENCY: '8' }))).toBe(4);
  });

  it('bounds environments per organization by the host limit (S6-3)', () => {
    expect(maxEnvironmentsPerOrganization(loadWorkerEnv(base))).toBe(3);
    expect(maxEnvironmentsPerOrganization(loadWorkerEnv({ ...base, WORKER_MAX_RUNNING_ENVIRONMENTS: '2' }))).toBe(2);
    expect(maxEnvironmentsPerOrganization(loadWorkerEnv({ ...base, WORKER_MAX_ENVIRONMENTS_PER_ORG: '6' }))).toBe(6);
    expect(() => loadWorkerEnv({ ...base, WORKER_MAX_RUNNING_ENVIRONMENTS: '4', WORKER_MAX_ENVIRONMENTS_PER_ORG: '5' })).toThrow(/WORKER_MAX_ENVIRONMENTS_PER_ORG/);
    expect(() => loadWorkerEnv({ ...base, WORKER_MAX_ENVIRONMENTS_PER_ORG: '0' })).toThrow(/WORKER_MAX_ENVIRONMENTS_PER_ORG/);
  });
});
