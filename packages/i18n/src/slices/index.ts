import { m1Slice } from './m1';
import { m2Slice } from './m2';
import { m3Slice } from './m3';
import { m4Slice } from './m4';
import { m5Slice } from './m5';
import type { LocaleSlice } from '../types';

export const ALL_LOCALE_SLICES: readonly LocaleSlice[] = [
  m1Slice,
  m2Slice,
  m3Slice,
  m4Slice,
  m5Slice,
];

export { m1Slice, m2Slice, m3Slice, m4Slice, m5Slice };
