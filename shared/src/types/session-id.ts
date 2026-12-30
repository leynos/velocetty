/** @file Session identity shared by IPC and clipboard contracts without coupling the two. */
/** Branded identifier for session entities. */
export type SessionId = string & {readonly brand: 'SessionId'};
