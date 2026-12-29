/** @file Builds synthetic channel state without mutating private counters. */
import {SessionOutputChannel} from '../../app/session-output-channel';
import type {SessionOutputChannelFactory} from '../../app/session-output-router';

/** Example: createOffsetSeededChannelFactory(uid, Number.MAX_SAFE_INTEGER) models exhaustion. */
export function createOffsetSeededChannelFactory(
  uid: string,
  total: number,
  seededAttachmentIndex = 0
): SessionOutputChannelFactory {
  let attachmentIndex = 0;
  return (channelUid, ports) => {
    const shouldSeed = channelUid === uid && attachmentIndex === seededAttachmentIndex;
    if (channelUid === uid) attachmentIndex += 1;
    return new SessionOutputChannel(ports, {
      producedBytes: shouldSeed ? total : 0,
      acknowledgedBytes: shouldSeed ? total : 0
    });
  };
}
