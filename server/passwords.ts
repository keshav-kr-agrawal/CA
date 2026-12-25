import { z } from 'zod';
import { fail } from './errors.ts';

export const password = z.string().min(12, 'Use at least 12 characters').max(200);

/** What guessing programs try first. A password has to be more than these with a year and a symbol after them. */
const COMMON = ('password passwort passw0rd p4ssword pass word qwertyuiop qwerty azerty asdfghjkl asdfgh zxcvbnm zxcvbn abcdefgh abcdef abcd abc letmein welcome admin administrator login master secret changeme iloveyou ' +
  'dragon monkey football cricket sunshine princess superman india bharat hindustan mumbai delhi kolkata chennai bangalore bengaluru hyderabad pune ganesh krishna shiva jaihind ' +
  'accountant accounts account office company practice chartered firm icai gst tally incometax january february march april june july august september october november december default test user root').split(' ').sort((a, b) => b.length - a.length);

/** Refuses passwords made of common words, the person's or firm's own name, runs and repeats. */
export function checkStrength(pw: string, about: (string | null | undefined)[] = []): void {
  const plain = pw.toLowerCase().replace(/[@4]/g, 'a').replace(/[$5]/g, 's').replace(/0/g, 'o').replace(/[1!]/g, 'i').replace(/3/g, 'e');
  const names = about.flatMap((x) => (x ?? '').toLowerCase().split(/[^a-z]+/)).filter((x) => x.length >= 3 && x !== 'com');
  const left = [pw.toLowerCase(), plain].map((p) => {
    for (const w of [...names.sort((a, b) => b.length - a.length), ...COMMON]) p = p.replaceAll(w, ' ');
    return p.replace(/[^a-z]/g, '').length;
  });
  const letters = pw.toLowerCase().replace(/[^a-z]/g, '');
  const kinds = new Set(pw.toLowerCase()).size;
  // Random characters have plenty of different ones and need no words at all.
  const random = kinds >= 10 && letters.length >= 4 && Math.min(...left) >= 4;
  if (kinds < 6 || !(random || Math.min(...left) >= 6)) fail(422, 'That password is too easy to guess. Use a few unrelated words, without your name, the firm\'s name or a run like 12345.');
}
