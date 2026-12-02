/**
 * The basic-ftp library the driver uses, the only one of the process, for applications that need
 * it: `import { basicFtp } from '@leyyo/legacy-ftp/sdk'`. Kept out of the main entry, so importing
 * the driver loads no library; the driver loads it when its connection opens.
 */
export * as basicFtp from 'basic-ftp';
