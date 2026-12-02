import type * as BasicFtp from 'basic-ftp';
import { LegacyLibrary } from '@leyyo/legacy';

/** basic-ftp, loaded when the first FTP connection opens (`basicFtp` of `/sdk` for applications). */
export const basicFtpLibrary = new LegacyLibrary<typeof BasicFtp>(() => import('basic-ftp'));
