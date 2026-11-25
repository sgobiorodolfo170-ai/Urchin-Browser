/** 测试驱动入口：真实worker + 与生产共享的协议/服务/存储，使用Node内置SQLite。 */
import { parentPort, workerData } from 'node:worker_threads';
import { EryaJournalStore } from '../../../src/main/erya/journal-store';
import { serveEryaJournal } from '../../../src/main/erya/journal-server';
import { eryaNativeDatabase } from '../../helpers/erya-native';
const input = workerData as { path: string; profileId: string };
if (!parentPort) throw Error('worker-required');
serveEryaJournal(parentPort, new EryaJournalStore(eryaNativeDatabase(input.path), input.profileId));
