import { describe, expect, it } from 'vitest';
import { nameForType } from './name-for-type.js';

describe('nameForType', () => {
  it('changes the extension only when the type changes', () => {
    expect(nameForType('a.jpeg', 'image/jpeg', 'image/jpeg')).toBe('a.jpeg');
    expect(nameForType('box.1.webp', 'image/webp', 'image/png')).toBe('box.1.png');
    expect(nameForType('photo', 'image/webp', 'image/jpeg')).toBe('photo.jpg');
  });
});
