import { createHash } from 'node:crypto';
import type { EryaProposal, EryaResourceRef } from '../../shared/erya-contract';
import type { NotebookDomain } from '../settings/notebook-domain';
import type { OperationJournal, JournalOwner } from './journal-contract';
import { journalOwnerSchema } from './journal-contract';
import type { EryaReceipt } from './runtime';
type Proposal = Extract<EryaProposal, { toolId: 'notebook.create' | 'notebook.rename' }>;
/** 笔记本名称操作：选定对象的元数据与全档案CAS，不读取正文。 */
export function createEryaNotebookDomain(
  notebooks: NotebookDomain,
  journal: OperationJournal,
  rawOwner: JournalOwner,
) {
  const owner = journalOwnerSchema.parse(rawOwner),
    api = notebooks.collaboration;
  const digest = (proposal: Proposal) =>
    createHash('sha256')
      .update(
        JSON.stringify({
          owner: { profileId: owner.profileId, workspaceId: owner.workspaceId },
          proposal,
        }),
      )
      .digest('hex');
  const parent = (proposal: Proposal, op: string) =>
    proposal.toolId === 'notebook.create'
      ? `notebook-${op}`
      : proposal.arguments.resource.resourceId;
  const command = (proposal: Proposal, op: string) => {
    const { resource, name } = proposal.arguments;
    return proposal.toolId === 'notebook.create'
      ? {
          action: 'notebook.create' as const,
          operationId: op,
          expectedSnapshotRevision: resource.resourceRevision,
          name,
        }
      : {
          action: 'notebook.rename' as const,
          operationId: op,
          expectedSnapshotRevision: resource.resourceRevision,
          name,
          notebookId: resource.resourceId,
          resourceId: resource.resourceId,
          expectedResourceRevision: api.readSelection(resource.resourceId, [], [], () => true)
            .notebookRevision,
        };
  };
  const receiptFor = (
    proposal: Proposal,
    result: { operationId: string; resourceId: string; resourceRevision: string },
  ) => ({
    operationId: result.operationId,
    resourceId: result.resourceId,
    beforeRevision: proposal.arguments.resource.resourceRevision,
    afterRevision: result.resourceRevision,
  });
  // 查询原命令不能用当前对象修订重建：查找时仍绑定原始请求摘要，业务回执独立核对。
  const lookup = async (op: string, proposal: Proposal) => {
    const [intent] = await journal.request({ action: 'get', owner, operationId: op });
    if (intent?.requestHash !== digest(proposal)) return null;
    return api.lookup(op, parent(proposal, op), () => true);
  };
  return {
    resolveNotebookTarget(ref: EryaResourceRef) {
      if (ref.resourceType !== 'notebook-collection' && ref.resourceType !== 'notebook-name')
        return null;
      try {
        const revision = notebooks.snapshotRevision();
        if (
          ref.resourceType === 'notebook-collection'
            ? ref.resourceId !== 'notebooks'
            : !notebooks.listNotebooks(() => true).some((n) => n.id === ref.resourceId)
        )
          return null;
        return {
          ref: { ...ref, resourceRevision: revision },
          profileId: owner.profileId,
          workspaceId: null,
        };
      } catch {
        return null;
      }
    },
    async writeNotebook(
      proposal: Proposal,
      operationId: string,
      signal: AbortSignal,
      authorize: () => void,
    ) {
      await journal.request({
        action: 'prepare',
        intent: {
          operationId,
          owner,
          requestHash: digest(proposal),
          resource: proposal.arguments.resource,
        },
      });
      const result = api.execute(command(proposal, operationId), () => {
        if (signal.aborted) throw Error('CANCELLED');
        authorize();
        return true;
      });
      const receipt = receiptFor(proposal, result);
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async findNotebookReceipt(operationId: string, proposal: Proposal) {
      const result = await lookup(operationId, proposal);
      if (result?.action !== proposal.toolId) return null;
      const receipt = receiptFor(proposal, result);
      await journal.request({ action: 'commit', owner, operationId, receipt });
      return receipt;
    },
    async verifyNotebook(receipt: EryaReceipt, proposal: Proposal) {
      try {
        const result = await lookup(receipt.operationId, proposal);
        const selected = api.readSelection(receipt.resourceId, [], [], () => true);
        return (
          !!result &&
          result.action === proposal.toolId &&
          result.resourceId === receipt.resourceId &&
          result.resourceRevision === receipt.afterRevision &&
          receipt.beforeRevision === proposal.arguments.resource.resourceRevision &&
          selected.notebookRevision === receipt.afterRevision &&
          selected.notebook.name === proposal.arguments.name
        );
      } catch {
        return false;
      }
    },
  };
}
