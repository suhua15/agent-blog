'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import styles from './Select.module.css';

export interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  options: SelectOption[];
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

/**
 * 单选下拉基元：弹层自绘（原生 `<select>` 的弹层由浏览器掌控，定位与配色都不受我们管），
 * 视觉与交互对齐 `ui/MultiSelect`；键盘支持 打开 / 上下移动 / 回车确认 / Esc 关闭。
 * ⚠️ 调用点只能传布局类（width / flex），外观归本基元。
 */
export default function Select({
  options,
  value,
  onChange,
  placeholder = '请选择…',
  disabled = false,
  className,
  ariaLabel,
}: SelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  // 展开时把高亮落在当前项上（在打开的那一刻算，别放进 effect —— 那里 setState 会触发级联渲染）
  const openDropdown = () => {
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setIsOpen(true);
  };

  // 只在展开期间接管「点外部关闭」；收起后不监听
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [isOpen]);

  const commit = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    setIsOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      setIsOpen(false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        openDropdown();
        return;
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + options.length) % options.length);
      return;
    }
    // 展开时空格 / 回车是「确认当前项」，不是「再点一次触发器」（原生按钮行为要拦掉）
    if (isOpen && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      commit(activeIndex);
    }
  };

  return (
    <div ref={containerRef} className={cn(styles.container, className)}>
      <button
        type="button"
        className={styles.trigger}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => (isOpen ? setIsOpen(false) : openDropdown())}
        onKeyDown={handleKeyDown}
      >
        <span className={cn(styles.value, !selected && styles.placeholder)}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown size={14} className={cn(styles.arrow, isOpen && styles.arrowOpen)} />
      </button>

      {isOpen ? (
        <div className={styles.dropdown} role="listbox" aria-label={ariaLabel}>
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <div
                key={option.value}
                role="option"
                aria-selected={isSelected}
                className={cn(
                  styles.option,
                  isSelected && styles.optionSelected,
                  index === activeIndex && styles.optionActive,
                )}
                onPointerEnter={() => setActiveIndex(index)}
                onClick={() => commit(index)}
              >
                <span className={styles.optionLabel}>{option.label}</span>
                {isSelected ? <Check size={13} /> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
