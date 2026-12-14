/**
 * Tool declarations; `DesktopPetWorld.tools()` binds the handlers. Descriptions are English whatever the
 * model-text language; the character caps on what the person reads follow the app language (`capFor`).
 */
import type { Language } from 'cortico/core/language.ts';
import type { ToolDef } from 'cortico/core/types.ts';
import { BUBBLE_SIZE_MAX, BUBBLE_SIZE_MIN, PET_ACTIONS, SCALE_MAX, SCALE_MIN, USER_MAX } from './config.ts';
import { capFor } from './i18n/index.ts';
import { MOVE_PARAMS_MAX } from './packs.ts';

/** Longest `pet_ask` option, in characters as seen, for Chinese, Japanese and Korean. */
export const ASK_OPTION_MAX = 40;

/** The declarations with the caps of the app language `language`. */
export const petToolDecls = (language: Language = 'zh'): Array<Omit<ToolDef, 'handler'>> => [
  {
    name: 'pet_say',
    tags: ['speak'],
    description: 'Say something in a speech bubble above the pet. Expressions and motions go into the script as markers: 【…】 plays them first and then starts a new bubble; <…> plays them when the typing reaches that point. The receipt says roughly how long it stays on screen; a non-empty script fails when the pet window is not connected.',
    parameters: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'What to say, with optional 【expression, motion】 and <expression> markers. One or two sentences per bubble. May be empty when images carry the message. Do not call this when you have nothing to say.' },
        images: { type: 'array', items: { type: 'string' }, description: 'Images to show the person with this line, each given by the handle that starts a [blob …] line in your context. They appear on the chat page only, not in the bubble.' },
      },
      required: ['script'],
    },
  },
  {
    name: 'pet_ask',
    tags: ['speak'],
    description: 'Show a question bubble with up to 3 options under it, plus by default a box for the person to write their own answer. Returns at once; the answer arrives later as an event, and so does closing the question unanswered. A new pet_say or pet_ask replaces a question not yet answered. When you are truly stuck and see no way forward, use pet_ask to ask the person here; do not substitute a pet_say report for the question and then end the turn.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, one sentence.' },
        options: { type: 'array', items: { type: 'string' }, maxItems: 3, description: `1–3 short options, at most ${capFor(ASK_OPTION_MAX, language)} characters each; longer ones are cut.` },
        allowOwnAnswer: { type: 'boolean', description: 'Offer a box for writing an own answer; default true.' },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'pet_move_to',
    tags: ['act'],
    description: 'Go somewhere on the screen the pet is on: walk (or run) along its bottom edge to a position, or go to one of the targets the current figure has of its own, which the environment section lists when it has any. Returns on arrival or interruption, after 30 seconds at most.',
    parameters: {
      type: 'object',
      properties: {
        to: { description: 'Target: a number from 0 to 1 (a fraction of the width of the screen the pet is on, 0 leftmost, 1 rightmost), left / center / right / cursor (the horizontal position of the mouse pointer), or the id of one of the current figure\'s own targets.', anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, { type: 'string' }] },
        run: { type: 'boolean', description: 'true to run; walks by default.' },
        params: { type: 'array', items: { type: 'number' }, maxItems: MOVE_PARAMS_MAX, description: 'Only for a figure\'s own target that takes numbers: them, in the order the environment section lists them.' },
      },
      required: ['to'],
    },
  },
  {
    name: 'pet_set',
    tags: ['act'],
    description: "Change your own looks and habits. Depending on the person's settings, some items take effect at once and others are first asked of the person in a bubble, changing only if they agree, with the receipt coming after their answer; the environment section says which items are which, and the values to choose from. Give only the items to change.",
    parameters: {
      type: 'object',
      properties: {
        figure: { type: 'string', description: 'Figure: coo, or the id of an installed figure. Switching to a figure pack without a scheme puts on its first one. A figure goes on at the size it last had on screen, unless scale is given too.' },
        scheme: { type: 'string', description: 'The dress of the current figure (or of the one being switched to): a preset id, or one option per axis joined with - in axis order (for Coo: palette-head-side-glasses-neck).' },
        roam: { type: 'string', enum: ['free', 'calm', 'off'], description: 'Walking about: free walks often, calm mostly stays put, off does not wander.' },
        snoreSeconds: { type: 'integer', minimum: 0, maximum: 3600, description: 'Seconds of snoring each time you fall asleep; 0 snores until you wake.' },
        sound: { type: 'boolean', description: 'Sound effects on or off.' },
        scale: { type: 'number', minimum: SCALE_MIN, maximum: SCALE_MAX, description: 'Size on screen, 1 being the default.' },
        bubbleSize: { type: 'number', minimum: BUBBLE_SIZE_MIN, maximum: BUBBLE_SIZE_MAX, description: "Width, padding, corners and tail of the speech bubbles (yours and the person's), 1 being the default; the text keeps its size." },
        fontSize: { type: 'number', minimum: BUBBLE_SIZE_MIN, maximum: BUBBLE_SIZE_MAX, description: 'Size of the text in the speech bubbles, 1 being the default; the bubbles keep their width.' },
        theme: { type: 'string', enum: ['dark', 'light'], description: 'dark is night (light body), light is day (dark body).' },
        hoverButtons: { type: 'array', items: { type: 'string', enum: [...PET_ACTIONS] }, maxItems: 6, description: 'The buttons beside you while the mouse pointer rests on you; your right-click menu shows the same ones, beside the settings, pause and quit the app provides. An empty list takes every hover button away, from the menu too.' },
        user: { type: 'string', maxLength: capFor(USER_MAX, language), description: `What you call the person, at most ${capFor(USER_MAX, language)} characters.` },
      },
    },
  },
  {
    name: 'pet_quiet',
    tags: ['act'],
    description: 'Keep quiet for a while: by default sound effects off and standing still, restored when the time is up; the settings stay as they are. If the person changes sound or walking themselves meanwhile, their choice holds and the quiet ends early. minutes 0 ends it now.',
    parameters: {
      type: 'object',
      properties: {
        minutes: { type: 'number', minimum: 0, maximum: 1440, description: 'Minutes of quiet.' },
        sound: { type: 'boolean', description: 'Sound effects during the quiet; default false.' },
        roam: { type: 'string', enum: ['off', 'calm'], description: 'Walking during the quiet; default off.' },
      },
      required: ['minutes'],
    },
  },
  {
    name: 'pet_act',
    tags: ['act'],
    description: 'Play a sequence of expressions or motions without speaking (the current figure\'s vocabulary is in the environment section). Returns at once; words marked as held until the next action stay on.',
    parameters: {
      type: 'object',
      properties: {
        actions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 6, description: 'Expression or motion words, played in order.' },
      },
      required: ['actions'],
    },
  },
  {
    name: 'pet_see_self',
    tags: ['read', 'snapshot'],
    description: 'See yourself as you are drawn on screen at the moment of the call. Returns one picture of the body alone, the figure in its dress, pose and expression on a plain grey backdrop, without bubbles or the desktop, and a line naming the figure and its dress. Fails while the pet window is hidden or not connected: nothing is drawn then.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'mcp_register',
    tags: ['act'],
    description: "Register an MCP service of your own and give it tools, or replace one you registered before. Files go into the pet's own directory for the id, `index.mjs` being the entry unless the transport is given as well; a stdio service starts from that directory, and a single file written without a transport is started as `node index.mjs`. At least one file is required. The call succeeds only once the service answers a tool listing: the receipt names the service, how many tools it adds and which, and those tools are callable from the next turn. It fails with the service's own words — a process that would not start, the end of its error output, a protocol error, a tool name already taken — so the code can be corrected and registered again. An id the person installed is refused: only they can remove it.",
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,31}$', description: 'Service id, lowercase letters, digits and hyphens, at most 32; it becomes part of every tool name (mcp_<id>_<tool>).' },
        name: { type: 'string', description: 'Name the service shows under in the tool list and the panel.' },
        description: { type: 'string', description: 'One sentence on what the service is for.' },
        transport: {
          description: 'How the service is reached. Omit it when the files carry the entry module: the service then runs as a stdio process with node.',
          anyOf: [
            { type: 'object', properties: { kind: { const: 'stdio' }, command: { type: 'string', description: 'Program to run, e.g. node.' }, args: { type: 'array', items: { type: 'string' }, description: 'Its arguments, e.g. ["index.mjs"]; relative paths are read from the service directory.' } }, required: ['kind', 'command', 'args'] },
            { type: 'object', properties: { kind: { const: 'http' }, url: { type: 'string', description: 'Address of a service already running elsewhere; http or https.' } }, required: ['kind', 'url'] },
          ],
        },
        files: {
          type: 'array',
          minItems: 1,
          description: "Files of the service, written under the pet's directory for this id before it starts; at least one is required, and the whole set is written on each register, so give every file each time. Paths are relative and may not leave the directory.",
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: "Path relative to the service directory, e.g. 'index.mjs'." },
              content: { type: 'string', description: 'The whole file.' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['id', 'name', 'files'],
    },
  },
  {
    name: 'mcp_unregister',
    tags: ['act'],
    description: 'Remove an MCP service you registered, its directory and its tools. The tools are gone from the next turn. Deleting removes every file in the service directory (code and data) and cannot be undone: call with confirm: true to delete for good, and replace a service by registering again under the same id instead of unregistering first when only the code changes. A service the person installed is refused: they remove it in the panel, and you can keep calling its tools meanwhile.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id.' },
        confirm: { type: 'boolean', description: 'Set true to delete the service directory for good; without it nothing is deleted and the receipt only warns.' },
      },
      required: ['id'],
    },
  },
  {
    name: 'mcp_list',
    tags: ['read'],
    description: 'List the MCP services: id and name, whether you registered it or the person installed it, whether it is running or failed and why, and the tools each one adds.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'mcp_call',
    tags: ['act'],
    description: 'Call a tool of an MCP service by service id and tool name, with the same effect as calling the tool the service adds (mcp_<id>_<tool>) directly. The receipt is what the service returned, or why it could not be called: no such service, no such tool, the service is not running, or it did not answer in time.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Service id.' },
        tool: { type: 'string', description: "Tool name as the service declares it, without the mcp_<id>_ prefix; the environment section lists them." },
        args: { type: 'object', description: "The tool's arguments, as its own schema takes them." },
      },
      required: ['id', 'tool'],
    },
  },
];
