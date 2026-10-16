import { describe, expect, it } from 'vitest';
import { regionsCsv } from '../../src/ui/report';
import { diffImages } from '../../src/core/diff';
import { classifyRegions } from '../../src/core/classify';
import { imageFrom } from '../../src/core/image';
import { enc } from './helpers';

describe('compare report', () => {
  it('CSV lists every region and escapes notes with commas and quotes', () => {
    const A = imageFrom([[0x100, [0, ...enc('say "hi", world'), 0, ...new Array(40).fill(1), 5]]]);
    const B = imageFrom([[0x100, [0, ...enc('say "yo", world'), 0, ...new Array(40).fill(1), 6]]]);
    const d = diffImages(A, B);
    const infos = classifyRegions(A, B, d.regions);
    const csv = regionsCsv(d.regions, infos).trim().split('\r\n');
    expect(csv.length).toBe(d.regions.length + 1);
    expect(csv[1]).toContain('text');
    expect(csv[1]).toContain('"""say ""hi"", world"" -> ""say ""yo"", world"""');
  });
});
