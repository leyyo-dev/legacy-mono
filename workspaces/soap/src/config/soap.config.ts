import {
  Config,
  Field,
  Sealed,
  Secret,
  TransportInsecureConfig,
  type TransportInsecure,
} from '@leyyo/core';
import type { LegacyOptions } from '@leyyo/legacy';
import type { LegacySoapPasswordType } from '../legacy-soap-password-type.ts';
import type { LegacySoapSecurity } from '../legacy-soap-security.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The FQN of `LegacySoapConfig`, its token in `.configure(...)`. */
export const LEGACY_SOAP_CONFIG = FQN.of('LegacySoapConfig');

/**
 * A SOAP header: XML as text (`<h:Token xmlns:h="urn:x">abc</h:Token>`), or an object the soap
 * library turns into XML without a namespace (`{ Token: 'abc' }`).
 */
export type LegacySoapHeader = string | Readonly<Record<string, unknown>>;

/**
 * The options of a SOAP connection as its config carries them: the WSDL, the address of the
 * service and the credentials. Headers and SOAP headers only the options give
 * (`LegacySoapOptions`).
 */
export interface LegacySoapConf extends LegacyOptions {
  /** The WSDL: an `http(s)` URL (`https://host/service?wsdl`) or the path of a local file. */
  readonly wsdlUrl: string;
  /** The address of the service, instead of the WSDL's (a test or a production address). */
  readonly endpoint?: string | undefined;
  /**
   * The exception from the transport policy of `@leyyo/core` (common-1660): off loopback an
   * `http://` WSDL or service address (the endpoint, else the WSDL's) opens only with
   * `insecure: { reason }`; `https://` with the server's certificate verified goes anywhere. The
   * reason is required in `staging` and `production`.
   */
  readonly insecure?: TransportInsecure | undefined;
  /** `none` (the default), `basic` (HTTP Basic) or `ws-security` (a UsernameToken). */
  readonly security?: LegacySoapSecurity | undefined;
  /** The user of `basic` and `ws-security`. */
  readonly user?: string | undefined;
  /** The password of `basic` and `ws-security`. */
  readonly password?: string | undefined;
  /** How `ws-security` sends the password: `text` (the default) or `digest`. */
  readonly passwordType?: LegacySoapPasswordType | undefined;
  /**
   * How many bytes an answer (a call's, the WSDL's, a schema's) may have; it is refused with
   * `LegacyQuotaError` as it is read, never read whole first. 10 MiB when missing, `0` for no
   * limit. A streamed answer (`stream: true` of `.native(...)`) is counted by axios as it is read and
   * cut at the limit the same way.
   */
  readonly maxResponseBytes?: number | undefined;
}

/** The options of a SOAP connection: those of the config, and what only code can give. */
export interface LegacySoapOptions extends LegacySoapConf {
  /** HTTP headers of every request: the WSDL, the calls and the health check. */
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** SOAP headers of every call; a call adds its own after them. */
  readonly soapHeaders?: readonly LegacySoapHeader[] | undefined;
}

/**
 * The config of a SOAP connection, `LEGACY_SOAP_*`, read only when a connection uses it
 * (`.configure(LEGACY_SOAP_CONFIG)`). The soap library reads no environment variable of its own,
 * so there are no aliases.
 */
@Config(LEGACY_SOAP_CONFIG, { prefix: 'LEGACY_SOAP', onDemand: true })
export class LegacySoapConfig implements LegacySoapConf {
  /** `LEGACY_SOAP_WSDL_URL`: the WSDL, an `http(s)` URL or the path of a local file. */
  @Field('leyyo.core.PlainText')
  @Sealed()
  wsdlUrl!: string;
  /** `LEGACY_SOAP_ENDPOINT`: the address of the service, instead of the WSDL's. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  endpoint: string | undefined;
  /** `LEGACY_SOAP_INSECURE_REASON`: the exception from the transport policy, with its reason. */
  @Field(TransportInsecureConfig)
  @Sealed()
  insecure!: TransportInsecureConfig;
  /** `LEGACY_SOAP_SECURITY`: `none`, `basic` or `ws-security`. */
  @Field('leyyo.legacy.soap.LegacySoapSecurity')
  @Sealed()
  security: LegacySoapSecurity = 'none';
  /** `LEGACY_SOAP_USER`: the user of `basic` and `ws-security`. */
  @Field('leyyo.core.PlainText | undefined')
  @Sealed()
  user: string | undefined;
  /** `LEGACY_SOAP_PASSWORD`: the password of `basic` and `ws-security`. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  @Sealed()
  password: string | undefined;
  /** `LEGACY_SOAP_PASSWORD_TYPE`: how `ws-security` sends the password, `text` or `digest`. */
  @Field('leyyo.legacy.soap.LegacySoapPasswordType')
  @Sealed()
  passwordType: LegacySoapPasswordType = 'text';
  /**
   * `LEGACY_SOAP_CONNECT_TIMEOUT_MS`: how long loading the WSDL and the health check may take;
   * `timeoutMs` when missing, `0` for no limit.
   */
  @Field('leyyo.core.Integer | undefined')
  connectTimeoutMs: number | undefined;
  /** `LEGACY_SOAP_TIMEOUT_MS`: how long one call may take; 60 s when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  timeoutMs: number | undefined;
  /** `LEGACY_SOAP_MAX_RESPONSE_BYTES`: how many bytes an answer may have; 10 MiB when missing, `0` for no limit. */
  @Field('leyyo.core.Integer | undefined')
  maxResponseBytes: number | undefined;
  /**
   * `LEGACY_SOAP_EAGER`: whether the connection opens at start; off when missing, so it opens on its first
   * operation. `LEGACY_EAGER` wins over it.
   */
  @Field('boolean | undefined')
  eager: boolean | undefined;
}
