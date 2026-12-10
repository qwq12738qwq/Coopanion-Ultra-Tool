/**
 * MCP services as World tools: one transport per service, the tool table cached and read
 * synchronously, and every MCP result turned into a `ToolOutcome`.
 *
 * `src/mcp/` holds the runtime the World mounts. A service is a stdio child process speaking
 * line-delimited JSON-RPC 2.0 (`protocol.ts`), started and supervised by `McpService`
 * (`client.ts`), recorded under `<mcpDir>` (`store.ts`) and listed by `McpRegistry`
 * (`registry.ts`), which is per World instance: the tool table of a World that was rebuilt
 * never outlives it. The code stays in `<mcpDir>/<id>/`; the process runs from `<runtimeDir>/<id>/`,
 * so what it writes while running stays out of the workspace. `adapter.ts` owns the names, tags
 * and result shapes the model sees.
 *
 * Nothing here throws into `tools()`: a service that fails to start, crashes or lists a name
 * already taken is dropped with a warning, and the rest of the World keeps working.
 */
export { McpRegistry, type McpRegistryOptions } from './registry.ts';
export { McpService, RECEIPT_STDERR_LINES, RESTART_DELAYS_MS, describeFailure, summarizeFailure, type McpServiceOptions } from './client.ts';
export {
  McpConnection, McpAbortedError, McpExitedError, McpRpcError, McpTimeoutError, PROTOCOL_VERSION, REQUEST_TIMEOUT_MS,
  STDERR_KEEP_BYTES, STDERR_KEEP_LINES,
  type McpConnectionOptions, type McpInitializeResult, type McpRequestOptions,
} from './protocol.ts';
export { normalizePart, outcomeOf, toToolDef, worldToolName, WORLD_NAME_MAX } from './adapter.ts';
export { installPackage, isPackageName, type InstalledCommand } from './installer.ts';
export {
  ID_PATTERN, MANIFEST_FILE, PLUGINS_FILE, isServiceId, moveMcpDir, readPetRecord, readRecords, rearrangeMcpDir, removePetDir,
  secretKey, serviceDir, writePetFile, writePetRecord, writeRecords,
} from './store.ts';
export type {
  McpAnnotations, McpCallOutcome, McpCallResult, McpContentItem, McpFailure, McpFailureStep, McpOwner, McpResult,
  McpServiceRecord, McpServiceState, McpToolInfo, McpToolView, McpTransport, PluginState,
} from './types.ts';
