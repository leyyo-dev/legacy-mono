import type * as Soap from 'soap';
import { LegacyLibrary } from '@leyyo/legacy';

/** soap, loaded when the first SOAP connection opens (`soap` of `/sdk` for applications). */
export const soapLibrary = new LegacyLibrary<typeof Soap>(() => import('soap'));
