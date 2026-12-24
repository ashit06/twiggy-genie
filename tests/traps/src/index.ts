// the evals module trap suite and shared eval helpers.
export * from './client';
export * from './dataset';
export * from './oracle';
export { runSuite, summarise, type SuiteOptions, type TrapDef, type TrapResult, type TrapStatus, type CheckResult } from './suite';
export { TRAPS } from './traps';
export { formatReport } from './report';
