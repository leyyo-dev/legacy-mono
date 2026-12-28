// The literals of the package get their FQNs here (the literal files hold only their lists):
// their texts are under these FQNs, and they are `literal` stereotypes.
import { defineLiteral } from '@leyyo/core';
import { LegacySoapPasswordTypeItems } from './legacy-soap-password-type.ts';
import { LegacySoapSecurityItems } from './legacy-soap-security.ts';
import { FQN } from './leyyo/namespace.ts';

defineLiteral(LegacySoapSecurityItems, FQN.of('LegacySoapSecurity'));
defineLiteral(LegacySoapPasswordTypeItems, FQN.of('LegacySoapPasswordType'));
