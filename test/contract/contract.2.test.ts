import { CONTRACT_GROUPS } from './gated';
import { runContract } from './runner';

runContract(CONTRACT_GROUPS[1] ?? []);
