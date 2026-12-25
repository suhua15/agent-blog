'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 「已到达最底部」的判定容差（像素）。
 *
 * 不留容差的话，用户手动滚到底也回不到跟随状态：平滑滚动收尾、设备像素比的取整
 * 都会留下零点几像素到几像素的余量，永远差那么一点点才算「到底」。
 */
const BOTTOM_THRESHOLD_PIXELS = 16;

export interface UseStickToBottomParams {
  /**
   * 组件当前是否可见。
   *
   * 外层用 CSS 隐藏（而非卸载）时必须传：隐藏期间 `scrollHeight` 为 0、滚动是空操作，
   * 重新可见那一刻要补一次贴底，否则用户会停在旧位置、看不到新流出来的内容。
   */
  enabled?: boolean;
  /**
   * 内容变化的触发器：数组里任一值变化即视为「来了新内容」，跟随中则贴底。
   *
   * 调用方只需声明「哪些变化算新内容」（消息数组、生成中标志…），不必关心滚动时机；
   * 数组是内联的也没关系，本 hook 把它展开成依赖数组，不比较数组引用。
   */
  triggers: readonly unknown[];
  /**
   * 会话级重置键（会话 ID）：变化时无条件贴底并恢复跟随。
   *
   * 换会话不该继承上一条的脱钩状态 —— 那是另一个上下文，用户没有理由停在中间。
   */
  resetKey?: string | null;
}

export interface StickToBottomHandles {
  /**
   * 挂到**滚动容器**上。这是回调 ref（不是 `useRef` 返回的节点）：
   * 容器会随「面板开合」等情况重建，普通 `useRef` 抓不到新节点，
   * 监听器就会留在已经卸载的旧节点上。
   */
  scrollContainerRef: (element: HTMLDivElement | null) => void;
  /** 是否处于贴底跟随：false 表示用户向上翻读期间已脱钩，此时不再自动滚动 */
  isPinned: boolean;
  /** 回到底部：滚到底并恢复跟随（「回到底部」悬浮按钮用） */
  scrollToBottom: () => void;
}

/**
 * 聊天流的「贴底跟随」。
 *
 * 只有两个状态，切换由滚动位置与用户动作决定：
 * - **贴底**（默认）：内容增长就滚到底；
 * - **脱钩**：用户一旦向上滚动就脱钩，此后 AI 继续吐字也不再动滚动条；
 *   等用户自己滚回最底部（容差 {@link BOTTOM_THRESHOLD_PIXELS} 像素内）才恢复贴底。
 *
 * 两个判据的取舍是有原因的：
 * 1. 触发脱钩的是**向上滚动**，不是「不在底部」。内容变高只会增大 `scrollHeight`、
 *    `scrollTop` 纹丝不动，若用「不在底部」判定，AI 每吐一个字都会把跟随误判成脱钩。
 * 2. 向上滚动一律脱钩，哪怕这次位移还落在容差内 —— 用户往回翻的意图与位移大小无关。
 */
export function useStickToBottom({
  enabled = true,
  triggers,
  resetKey = null,
}: UseStickToBottomParams): StickToBottomHandles {
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null);
  const [isPinned, setIsPinned] = useState(true);

  /** 事件监听器里要读最新的贴底状态：闭包只会拿到首次渲染的那一份 */
  const isPinnedRef = useRef(true);
  /** 上一次观察到的 `scrollTop`，用来分辨「用户往上滚」与「内容变高把我们顶出去」 */
  const lastScrollTopRef = useRef(0);

  const pin = useCallback(() => {
    isPinnedRef.current = true;
    setIsPinned(true);
  }, []);

  const unpin = useCallback(() => {
    isPinnedRef.current = false;
    setIsPinned(false);
    // 掐断在途的平滑滚动。贴在底部跟随期间，每来一段内容就会重发一次贴底动画，
    // 而那个动画会继续跑到它自己的目标，把用户刚滚上去的位置又抹平 —— 位置判据随后
    // 就会把手动脱钩误读成「又滚到底了」而重新粘上。重新赋值 scrollTop 是取消
    // 进行中平滑滚动的标准做法（新滚动操作会中止上一个），随后的滚轮位移才落得住。
    if (scrollContainer) {
      scrollContainer.scrollTo({ top: scrollContainer.scrollTop, behavior: 'auto' });
    }
  }, [scrollContainer]);

  /**
   * 程序滚动到底。只写 ref，不动 React 状态：
   * - ref 是**行为**上的唯一真相（决定下一次内容变化要不要跟着滚）；
   * - `isPinned` 状态只服务于「按钮显不显示」，它是外部系统（滚动位置）的镜像，
   *   由 scroll 监听器统一落定 —— effect 体里同步 setState 会引发级联渲染，
   *   而滚动本身必定回灌 scroll 事件，状态自己会跟上。
   */
  const followToBottom = useCallback(
    (behavior: ScrollBehavior) => {
      if (!scrollContainer) return;
      isPinnedRef.current = true;
      scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior });
    },
    [scrollContainer],
  );

  /** 回到底部：供按钮 / 发送等**事件回调**调用 —— 这里可以立刻翻状态，按钮当场消失 */
  const scrollToBottom = useCallback(() => {
    pin();
    followToBottom('smooth');
  }, [followToBottom, pin]);

  const scrollContainerRef = useCallback((element: HTMLDivElement | null) => {
    // 换容器（重建）时旧的 scrollTop 没有意义，直接以新容器的当前位置为基准，
    // 否则第一次 scroll 事件会把「0 到新位置」误判成用户往上滚
    if (element) lastScrollTopRef.current = element.scrollTop;
    setScrollContainer(element);
  }, []);

  useEffect(() => {
    if (!scrollContainer || !enabled) return;

    const handleScroll = () => {
      const { scrollHeight, scrollTop, clientHeight } = scrollContainer;
      const scrolledUp = scrollTop < lastScrollTopRef.current - 1;
      // 必须是「往下走了」才算回到跟随，不能只要求「没往上走」：
      // 冻结位置（脱钩时掐断动画）本身也会触发一次 scroll 事件，位置刚好在容差内，
      // 用「没往上走」判定会把这次冻结当成用户滚回了底部，脱钩当场失效。
      const scrolledDown = scrollTop > lastScrollTopRef.current + 1;
      lastScrollTopRef.current = scrollTop;
      const distanceToBottom = scrollHeight - scrollTop - clientHeight;

      // 往下来到最底部 → 恢复跟随（用户自己滚回来的，或本轮跟随刚滚到底）
      if (scrolledDown && distanceToBottom <= BOTTOM_THRESHOLD_PIXELS) {
        pin();
        return;
      }
      // 确实往上走了且停在中间 → 脱钩。只凭「不在底部」判定会误伤内容增长
      if (scrolledUp && distanceToBottom > BOTTOM_THRESHOLD_PIXELS) unpin();
    };

    // 向上滚轮 = 用户明确想往回读，立即脱钩，不等那次滚动真的发生：
    // 一次滚轮可能只移动几像素，落在容差内会被「到最底」判据当场又粘回去。
    // 前提是容器真的还能往上滚 —— 否则这次滚轮属于外层的页面/弹窗，
    // 在它的滚动区上漂过去就顺手把本列表的跟随关掉，纯属误伤。
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && scrollContainer.scrollTop > 0) unpin();
    };

    scrollContainer.addEventListener('scroll', handleScroll, { passive: true });
    scrollContainer.addEventListener('wheel', handleWheel, { passive: true });
    return () => {
      scrollContainer.removeEventListener('scroll', handleScroll);
      scrollContainer.removeEventListener('wheel', handleWheel);
    };
  }, [scrollContainer, enabled, pin, unpin]);

  // ① 容器挂载 / 重新挂载 / 重新可见：直接落到底，不走动画 ——
  //    新挂载的列表停在 scrollTop = 0，动画只会让用户先看一遍顶部滑过去。
  //    必须声明在内容跟随之前：同一次提交里两个 effect 都会跑，先瞬时落底，
  //    随后的平滑跟随就成了同位置的空操作。
  useEffect(() => {
    if (!enabled || !isPinnedRef.current) return;
    followToBottom('auto');
  }, [enabled, scrollContainer, followToBottom]);

  // ② 来了新内容：跟随中才贴底
  useEffect(() => {
    if (!enabled || !isPinnedRef.current) return;
    followToBottom('smooth');
    // 触发器是「哪些变化算新内容」的唯一表达式，直接展开成依赖数组
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, followToBottom, ...triggers]);

  // ③ 换会话 / 换引用上下文：无条件贴底并恢复跟随。
  //    这里不直接写 `isPinned` 状态：一次瞬时落底必定回灌 scroll 事件，
  //    由监听器的位置判据把状态翻回来，不需要在 effect 体里 setState。
  useEffect(() => {
    if (!enabled) return;
    followToBottom('auto');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  return { scrollContainerRef, isPinned, scrollToBottom };
}
