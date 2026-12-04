import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nameProcess } from '../src/children/worker.js';

describe('nameProcess', () => {
  it('names a child after its job on Linux and macOS', () => {
    for (const platform of ['linux', 'darwin']) {
      for (const name of ['web', 'transfer', 'api', 'jobs']) {
        const target = {};
        nameProcess(name, { platform, target });
        assert.equal(target.title, `photo:${name}`);
        assert.ok(target.title.length <= 15, 'the kernel keeps 15 characters of a process name (top)');
      }
    }
  });
  it('leaves the title alone on Windows (it would only rename the shared console window)', () => {
    const target = { title: 'unchanged' };
    nameProcess('api', { platform: 'win32', target });
    assert.equal(target.title, 'unchanged');
  });
});
