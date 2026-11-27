import type { UrchinApi } from '../../preload';
import type { EryaPreviewRequest } from '../../shared/erya-preview-contract';
export async function preview(request: EryaPreviewRequest) {
  const api = window.urchin as unknown as Pick<UrchinApi, 'erya'>;
  const result = await api.erya(request);
  if (!result.ok) throw Error(result.code);
  return result.data;
}
export function previewError(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  const messages: Record<string, string> = {
    MODEL_NOT_CONFIGURED: '请先在设置 → 二丫中配置并选择模型与密钥，再发送普通对话。',
    VALIDATION: '配置校验未通过，请检查 API 地址、模型及密钥格式。',
    CREDENTIAL_STORAGE_UNAVAILABLE: '密钥加密存储不可用，尚未保存。请检查系统凭据服务后重试。',
    IDEMPOTENCY_CONFLICT: '消息上下文已变化，请编辑草稿后重新发送；原任务不会重复执行。',
    UNSUPPORTED_GOAL: '本地模式仅支持“收藏当前页”；其他指令请在输入区模型菜单中选择已配置模型。',
    NO_PAGE: '请选择当前工作区的网页后重试。',
    NO_FOLDER: '请选择有效的书签文件夹、笔记本或已有笔记后重试。',
    SOURCE_LIMIT: '所选便签正文合计超过16000字符，请减少来源或缩短正文后重新确认；内容不会被截断。',
    REVISION_CONFLICT: '页面、文件夹或任务已变化，请刷新并重新确认。',
    PERMISSION_DENIED:
      '当前模式或项目授权不允许此操作。请在“项目授权”中选择所需对象及所属容器，并确认权限等级。',
    POLICY_EXPIRED: '当前任务授权已使用，请打开“项目授权”重新确认范围，或明确选择会话授权。',
    OUTBOUND_DENIED: '已禁止模型和搜索外发，请在“项目授权”中确认是否允许。',
    PROVIDER_CONFIRMATION_REQUIRED: '模型服务商已变化，请打开“项目授权”核对处理范围并确认一次。',
    OUTCOME_UNKNOWN:
      '结果暂不确定。请先查看任务；若无法刷新，请重新打开浏览器后认领并核查，勿重复提交。',
    STATE: '任务状态已变化，或另一个操作正在处理中，请刷新。',
    APPROVAL_EXPIRED: '审批已过期，请停止此任务并重新发送。',
    BUDGET_EXCEEDED: '已到达调用或存储额度，请查看任务与授权预算；结果未知时勿重复提交。',
  };
  return messages[code] ?? '操作未完成，草稿已保留。请刷新后重试。';
}
