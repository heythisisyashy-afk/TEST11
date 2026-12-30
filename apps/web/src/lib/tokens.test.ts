// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { tokens } from './api';

describe('stored session (tokens)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clear() also removes the stored branch so a previous dataset cannot poison the next login', () => {
    tokens.set('access', 'refresh');
    tokens.setBranch('branch-1');
    tokens.clear();
    expect(tokens.getAccess()).toBeNull();
    expect(tokens.getRefresh()).toBeNull();
    expect(tokens.getBranch()).toBeUndefined();
  });

  it('clearBranch() removes only the branch and keeps the session tokens', () => {
    tokens.set('access', 'refresh');
    tokens.setBranch('branch-1');
    tokens.clearBranch();
    expect(tokens.getAccess()).toBe('access');
    expect(tokens.getBranch()).toBeUndefined();
  });
});
