// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * ADR 0034 — 快捷键引导纯核心。
 * 徽标推导（effectiveChord 末位为纯数字 / 反引号才出徽标）+ hold-reveal 状态机
 * （按住 Ctrl/Alt → 500ms 防误触 → 揭示；松开或失焦取消）。
 * 无框架依赖，供 scripts/shortcut-guide-checks.ts 直接断言。
 */

export type GuideModifier = "ctrl" | "alt";
export type GuideHoldState = "idle" | "pending" | "revealed";

export interface GuideKeyEvent {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  target?: unknown;
}

/** `power.shortcutGuideEnabled` 读取：缺省视为开启，仅显式 false 关闭。 */
export function readShortcutGuideEnabled(
  values: Record<string, unknown> | undefined | null,
): boolean {
  const raw = values?.["power.shortcutGuideEnabled"];
  return raw === undefined ? true : raw === true;
}

/**
 * 徽标字符：末位为 1–9 → 该数字；反引号 → `（默认工作组 Alt+`）。
 * 其余（重映射为非数字）→ null，即隐藏徽标，避免误导。
 */
export function guideBadgeForChordKey(key: string | undefined | null): string | null {
  if (!key) return null;
  if (/^[1-9]$/.test(key)) return key;
  if (key === "`") return "`";
  return null;
}

/** 某动作当前生效绑定的徽标（无绑定或不合格 → null）。 */
export function guideBadgeForActionId(
  actionId: string,
  chordsFor: (actionId: string) => ReadonlyArray<{ key: string }>,
): string | null {
  const chord = chordsFor(actionId)[0];
  return guideBadgeForChordKey(chord?.key);
}

export type GuideChordLike = { key: string; ctrl?: boolean; alt?: boolean };

/**
 * 高亮态（第二期）：无数字序号的目标只显示键名。按当前按住的修饰键，
 * 在候选动作里找第一个以该修饰键开头的生效绑定，返回其键名标签；否则 null。
 */
export function guideHighlightForActionIds(
  actionIds: readonly string[],
  chordsFor: (actionId: string) => ReadonlyArray<GuideChordLike>,
  labelsFor: (actionId: string) => readonly string[],
  modifier: GuideModifier,
): string | null {
  for (const actionId of actionIds) {
    const chord = chordsFor(actionId)[0];
    if (!chord) continue;
    const onModifier = modifier === "ctrl" ? chord.ctrl : chord.alt;
    if (!onModifier) continue;
    return labelsFor(actionId)[0] ?? null;
  }
  return null;
}

export interface GuideHoldController {
  handleKeydown(event: GuideKeyEvent): void;
  handleKeyup(event: { key: string }): void;
  handleBlur(): void;
  readonly state: GuideHoldState;
  readonly activeModifier: GuideModifier | null;
  dispose(): void;
}

/**
 * hold-reveal 状态机。事件驱动、回调通知，不持有 DOM。
 * - idle →（按下 Ctrl/Alt 且目标可编辑）pending，500ms 后 revealed
 * - 松开被跟踪修饰键 / 窗口失焦 / 按下其他非数字键 → 回 idle（回调 onHide）
 * - 引导期间按数字不拦截（由调用方决定是否执行动作），状态保持
 */
export function createGuideHoldController(options: {
  revealDelayMs?: number;
  isEditableTarget?: (target: unknown) => boolean;
  onReveal?: (modifier: GuideModifier) => void;
  onHide?: (modifier: GuideModifier) => void;
} = {}): GuideHoldController {
  const revealDelayMs = options.revealDelayMs ?? 500;
  const isEditableTarget = options.isEditableTarget ?? (() => false);

  let state: GuideHoldState = "idle";
  let active: GuideModifier | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function reset(notifyHide: boolean): void {
    clearTimer();
    const had = state !== "idle" && active !== null;
    const modifier = active;
    state = "idle";
    active = null;
    if (notifyHide && had && modifier !== null) {
      options.onHide?.(modifier);
    }
  }

  function reveal(): void {
    timer = null;
    if (active === null) return;
    state = "revealed";
    options.onReveal?.(active);
  }

  return {
    get state() {
      return state;
    },
    get activeModifier() {
      return active;
    },
    handleKeydown(event) {
      if (isEditableTarget(event.target)) {
        reset(true);
        return;
      }
      const modifier: GuideModifier | null =
        event.key === "Control" && !event.altKey && !event.metaKey
          ? "ctrl"
          : event.key === "Alt" && !event.ctrlKey && !event.metaKey
            ? "alt"
            : null;
      if (modifier !== null) {
        if (state === "idle") {
          active = modifier;
          state = "pending";
          timer = setTimeout(reveal, revealDelayMs);
        } else if (modifier !== active) {
          // 另一个修饰键接管：先收起旧引导，再为它重开防误触计时。
          reset(true);
          active = modifier;
          state = "pending";
          timer = setTimeout(reveal, revealDelayMs);
        }
        return;
      }
      // 引导期间允许按数字/反引号触发动作（不拦截）；其余键取消引导。
      const isGuideKey = /^[0-9`]$/.test(event.key);
      if (state !== "idle" && !isGuideKey) {
        reset(true);
      }
    },
    handleKeyup(event) {
      if (
        (event.key === "Control" && active === "ctrl") ||
        (event.key === "Alt" && active === "alt")
      ) {
        reset(true);
      }
    },
    handleBlur() {
      reset(true);
    },
    dispose() {
      reset(false);
    },
  };
}
