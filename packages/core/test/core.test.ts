import { describe, expect, it } from 'vitest';
import { CONFIG_SCHEMA_VERSION, PASS, PROTOCOL_VERSION } from '../src/index.js';

describe('core contract', () => {
  it('exposes protocol and config versions', () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(CONFIG_SCHEMA_VERSION).toBe(1);
  });

  it('PASS decision is a frozen pass', () => {
    expect(PASS.kind).toBe('pass');
    expect(Object.isFrozen(PASS)).toBe(true);
  });
});
