// Development / test provider: nothing leaves the process. Messages are kept in memory (tests inspect `sentLog`)
// and printed in development. It is NOT a stand-in for delivery: production refuses to start with it (see env.ts).
import type { EmailMessage, EmailProvider, PushMessage, PushProvider, PushResult, SendResult, SmsMessage, SmsProvider } from '../types';

export type LoggedMessage =
  | { channel: 'EMAIL'; at: Date; msg: EmailMessage }
  | { channel: 'SMS'; at: Date; msg: SmsMessage }
  | { channel: 'PUSH'; at: Date; msg: PushMessage };

export const sentLog: LoggedMessage[] = [];
const keep = (m: LoggedMessage) => {
  sentLog.push(m);
  if (sentLog.length > 500) sentLog.shift();
  if (process.env.NODE_ENV === 'development' || (!process.env.NODE_ENV && !process.env.QUIET_COMMS)) console.log(`[comms:${m.channel}]`, JSON.stringify(m.msg));
};
let n = 0;

export class LogEmailProvider implements EmailProvider {
  readonly name = 'log';
  async send(msg: EmailMessage): Promise<SendResult> { keep({ channel: 'EMAIL', at: new Date(), msg }); return { id: `log-${++n}` }; }
}
export class LogSmsProvider implements SmsProvider {
  readonly name = 'log';
  async send(msg: SmsMessage): Promise<SendResult> { keep({ channel: 'SMS', at: new Date(), msg }); return { id: `log-${++n}` }; }
}
export class LogPushProvider implements PushProvider {
  readonly name = 'log';
  async send(msg: PushMessage): Promise<PushResult> { keep({ channel: 'PUSH', at: new Date(), msg }); return { id: `log-${++n}` }; }
}
