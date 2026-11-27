import { REPO_METHODS, REPO_NAMES } from '@core/data/repositories/contract/methods';
import { describe, expect, it } from 'vitest';

import { findRoute, PUBLIC_METHODS, ROUTES } from '../src/rpc/routeTable';
import { MAX_NAME_LENGTH, nameLength, SCHEMAS } from '../src/rpc/schemas';

const parse = (repo: string, method: string, args: unknown) => findRoute(repo, method)?.schema.safeParse(args);

describe('route table (Requirement 4.1)', () => {
  it('has exactly one route per contract method', () => {
    const contract = REPO_NAMES.flatMap((repo) => Object.keys(REPO_METHODS[repo]).map((m) => `${repo}.${m}`));
    expect([...ROUTES.keys()].sort()).toEqual(contract.sort());
    expect(findRoute('race', 'join')?.path).toBe('/rpc/race/join');
    expect(findRoute('race', 'teleport')).toBeUndefined();
  });

  it('opens only the six signed-out methods (Requirement 4.6)', () => {
    expect([...ROUTES.values()].filter((r) => r.public).map((r) => `${r.repo}.${r.method}`)).toEqual([...PUBLIC_METHODS]);
  });
});

describe('argument schemas (Requirements 4.3, 31.3)', () => {
  it('accept the calls the app makes', () => {
    expect(parse('reading', 'recordPageTurn', ['crime', 124])?.success).toBe(true);
    expect(parse('auth', 'signInWithProvider', ['google'])?.success).toBe(true);
    expect(parse('auth', 'signInWithProvider', ['google', 'logIn'])?.success).toBe(true);
    expect(parse('exchange', 'answer', ['req-1', { accept: true, pickedBookId: 'pb-1' }])?.success).toBe(true);
    expect(parse('exchange', 'answer', ['req-1', { accept: false }])?.success).toBe(true);
    expect(
      parse('chat', 'propose', [
        's-1',
        { day: '2027-04-17', time: '15:00', place: { name: 'Chapter House', street: 'Main', type: 'café' }, saveToMyPlaces: false },
      ])?.success,
    ).toBe(true);
    expect(parse('profile', 'saveCard', [{ name: 'corvid_reads', face: { kind: 'colour', colour: 'coal' } }])?.success).toBe(true);
  });

  it('refuse wrong arity, wrong types and oversized text', () => {
    expect(parse('reading', 'recordPageTurn', ['crime'])?.success).toBe(false);
    expect(parse('reading', 'recordPageTurn', ['crime', -1])?.success).toBe(false);
    expect(parse('reading', 'recordPageTurn', ['crime', 1.5])?.success).toBe(false);
    expect(parse('auth', 'signUp', ['a@b.example', 'short'])?.success).toBe(false);
    expect(parse('note', 'add', [{ bookId: 'crime', page: 1, audience: 'friends', text: 'x'.repeat(501) }])?.success).toBe(false);
    expect(parse('note', 'add', [{ bookId: 'crime', page: 1, audience: 'friends', text: '   ' }])?.success).toBe(false);
    // 1 to 240 characters (UI Requirement 60.4)
    expect(parse('chat', 'send', ['s-1', 'x'.repeat(241)])?.success).toBe(false);
    expect(parse('chat', 'send', ['s-1', 'x'.repeat(240)])?.success).toBe(true);
    expect(parse('chat', 'send', ['s-1', ''])?.success).toBe(false);
    expect(
      parse('chat', 'propose', [
        's-1',
        { day: '17 April', time: '3pm', place: { name: 'x', street: '', type: 'pub' }, saveToMyPlaces: false },
      ])?.success,
    ).toBe(false);
    expect(
      parse('club', 'create', [{ name: 'x'.repeat(41), bookId: 'b', pace: 'chapterADay', readers: [], openToAnyone: true }])?.success,
    ).toBe(false);
    expect(parse('checkpoint', 'answer', ['cp-1', 3])?.success).toBe(false);
  });

  it('count reader names as the app does, in code points', async () => {
    // loaded by a path the compiler does not follow: the module type-imports app state the backend does not install
    const path = '@core/engines/onboardingSetup';
    const engine = (await import(/* @vite-ignore */ path)) as { MAX_NAME_LENGTH: number; nameLength: (s: string) => number };
    expect(MAX_NAME_LENGTH).toBe(engine.MAX_NAME_LENGTH);
    for (const name of ['corvid', 'Ñandú_lector', '读书的人', 'reader🦉🦉', '']) expect(nameLength(name)).toBe(engine.nameLength(name));
    expect(parse('profile', 'checkName', ['🦉'.repeat(18)])?.success).toBe(true);
    expect(parse('profile', 'checkName', ['🦉'.repeat(19)])?.success).toBe(false);
  });

  it('cover every repository', () => {
    expect(Object.keys(SCHEMAS).sort()).toEqual([...REPO_NAMES].sort());
  });
});
