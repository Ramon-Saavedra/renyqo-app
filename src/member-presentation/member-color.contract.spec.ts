import { createHash } from 'node:crypto';
import { MEMBER_COLOR_IDS, MEMBER_COLOR_TOKENS } from './member-color.catalog';

it('preserves the reviewed cross-repository membership ink contract', () => {
  // Same standalone golden as frontend Task 01; ordinary CI needs only this repo.
  const contract = MEMBER_COLOR_IDS.map((id) => [
    id,
    MEMBER_COLOR_TOKENS[id].lightInk,
    MEMBER_COLOR_TOKENS[id].darkInk,
  ]);
  expect(
    createHash('sha256').update(JSON.stringify(contract)).digest('hex'),
  ).toBe('9f32b5353ef7c19daaebc512208f1bc7b9e295b3b0b32e95f8b31d3346a3a57b');
});
