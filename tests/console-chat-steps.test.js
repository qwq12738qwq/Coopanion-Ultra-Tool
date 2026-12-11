// @vitest-environment jsdom
/**
 * 对话页活动步的显示过滤:文件工具与 MCP 工具照常显示(无本地化标签时回落原名),
 * 只有流程工具(end_turn/console_send/事件帧)不进对话页。
 */
import { describe, expect, it } from 'vitest';
import { shownSteps } from '../console/features/chat/index.ts';
import { STEP } from '../console/features/chat/strings.ts';

describe('shownSteps', () => {
  it('放行文件工具、MCP 工具与宠物/CUA 步,挡掉流程工具', () => {
    expect(shownSteps([
      'read_file', 'edit_file', 'mcp_chaoxing_site_open_url', 'pet_cua_click', 'pet_act',
      'end_turn', 'console_send', 'external_event_frame',
    ])).toEqual(['read_file', 'edit_file', 'mcp_chaoxing_site_open_url', 'pet_cua_click', 'pet_act']);
  });

  it('流程工具单独出现时整行步为空(不渲染活动行)', () => {
    expect(shownSteps(['end_turn'])).toEqual([]);
  });

  it('文件工具与 MCP 管理工具有本地化标签', () => {
    for (const name of ['read_file', 'write_file', 'edit_file', 'append_file', 'delete_file', 'move_file', 'list_files', 'glob_files', 'grep_files', 'save_blob', 'mcp_register', 'mcp_unregister', 'mcp_list', 'mcp_call']) {
      expect(STEP[name], name).toBeTruthy();
    }
  });
});
