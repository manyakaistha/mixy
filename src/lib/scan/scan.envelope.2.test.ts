// Quarter 2 of the 48-variant seeded envelope (see testing/envelope.ts and scan.test.ts).
import * as vitest from 'vitest';
import { defineEnvelope } from './testing/envelope';

defineEnvelope(vitest, 24, 36);
