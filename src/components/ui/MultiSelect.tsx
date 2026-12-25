'use client';

import {
  useState,
  useRef,
  useEffect,
  useMemo,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { Check, ChevronDown, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils/classNames';
import styles from './MultiSelect.module.css';

export interface MultiSelectOption {
  value: string;
  label: string;
  description?: string;
}

export interface MultiSelectProps {
  /** 备选列表 */
  options: MultiSelectOption[];
  /** 当前选中的值列表 */
  value: string[];
  /** 选中值变化回调 */
  onChange: (newValue: string[]) => void;
  /** 无选中时的占位文案 */
  placeholder?: string;
  /** 是否允许输入并创建新选项 */
  allowCreate?: boolean;
  /** 禁用状态 */
  disabled?: boolean;
  /** 容器自定义类名 */
  className?: string;
}

export default function MultiSelect({
  options,
  value,
  onChange,
  placeholder = '请选择...',
  allowCreate = false,
  disabled = false,
  className,
}: MultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 点击外部自动关闭下拉菜单
  useEffect(() => {
    const handleDocumentClick = (event: globalThis.MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocumentClick);
    return () => {
      document.removeEventListener('mousedown', handleDocumentClick);
    };
  }, []);

  // 过滤后的选项列表
  const filteredOptions = useMemo(() => {
    const keyword = searchKeyword.trim().toLowerCase();
    if (!keyword) return options;
    return options.filter(
      (option) =>
        option.label.toLowerCase().includes(keyword) ||
        option.value.toLowerCase().includes(keyword),
    );
  }, [options, searchKeyword]);

  // 判断当前输入的内容是否可以作为新项创建
  const canCreate = useMemo(() => {
    if (!allowCreate) return false;
    const trimmed = searchKeyword.trim();
    if (!trimmed) return false;
    const existsInOptions = options.some(
      (option) =>
        option.value.toLowerCase() === trimmed.toLowerCase() ||
        option.label.toLowerCase() === trimmed.toLowerCase(),
    );
    const existsInValue = value.some(
      (val) => val.toLowerCase() === trimmed.toLowerCase(),
    );
    return !existsInOptions && !existsInValue;
  }, [allowCreate, options, searchKeyword, value]);

  // 切换选项选中状态
  const toggleOption = (optionValue: string) => {
    if (value.includes(optionValue)) {
      onChange(value.filter((val) => val !== optionValue));
    } else {
      onChange([...value, optionValue]);
    }
    setSearchKeyword('');
    inputRef.current?.focus();
  };

  // 移除某个选中的值
  const handleRemoveTag = (
    tagValue: string,
    event?: MouseEvent<HTMLButtonElement>,
  ) => {
    event?.stopPropagation();
    onChange(value.filter((val) => val !== tagValue));
    inputRef.current?.focus();
  };

  // 清空所有选中项
  const handleClearAll = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onChange([]);
    setSearchKeyword('');
    inputRef.current?.focus();
  };

  // 创建新选项
  const handleCreateNew = () => {
    const trimmed = searchKeyword.trim();
    if (!trimmed) return;
    if (!value.includes(trimmed)) {
      onChange([...value, trimmed]);
    }
    setSearchKeyword('');
    inputRef.current?.focus();
  };

  // 键盘事件交互
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !searchKeyword && value.length > 0) {
      // 当搜索框无文本且按退格时，删除最后一个已选标签
      onChange(value.slice(0, -1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (canCreate) {
        handleCreateNew();
      } else if (filteredOptions.length > 0) {
        // 默认选中过滤出的第一项
        toggleOption(filteredOptions[0].value);
      }
    } else if (event.key === 'Escape') {
      setIsOpen(false);
    }
  };

  // 获取某个值的展示标签（优先从 options 中查找 label，找不到则直接展示值）
  const getTagLabel = (tagValue: string) => {
    const matched = options.find((option) => option.value === tagValue);
    return matched ? matched.label : tagValue;
  };

  return (
    <div
      ref={containerRef}
      className={cn(styles.container, disabled && styles.disabled, className)}
    >
      {/* 包含标签和搜索输入的外框 */}
      <div
        className={cn(styles.inputBox, isOpen && styles.inputBoxFocused)}
        onClick={() => {
          if (!disabled) {
            setIsOpen(true);
            inputRef.current?.focus();
          }
        }}
      >
        {/* 已选中的标签列表 */}
        {value.map((selectedVal) => (
          <span key={selectedVal} className={styles.tagBadge}>
            <span className={styles.tagLabel}>{getTagLabel(selectedVal)}</span>
            {!disabled && (
              <button
                type="button"
                className={styles.removeButton}
                onClick={(event) => handleRemoveTag(selectedVal, event)}
                aria-label={`移除标签 ${selectedVal}`}
              >
                <X size={12} />
              </button>
            )}
          </span>
        ))}

        {/* 内部搜索输入框 */}
        <div className={styles.searchField}>
          <input
            ref={inputRef}
            type="text"
            className={styles.textInput}
            value={searchKeyword}
            onChange={(event) => {
              setSearchKeyword(event.target.value);
              if (!isOpen) setIsOpen(true);
            }}
            onFocus={() => setIsOpen(true)}
            onKeyDown={handleKeyDown}
            placeholder={value.length === 0 ? placeholder : ''}
            disabled={disabled}
          />
        </div>

        {/* 尾部操作按钮 */}
        <div className={styles.actionGroup}>
          {!disabled && value.length > 0 && (
            <button
              type="button"
              className={styles.clearButton}
              onClick={handleClearAll}
              title="清空全部"
            >
              <X size={14} />
            </button>
          )}
          <span
            className={cn(
              styles.arrowIcon,
              isOpen && styles.arrowIconRotated,
            )}
            aria-hidden
          >
            <ChevronDown size={14} />
          </span>
        </div>
      </div>

      {/* 下拉浮层 */}
      {isOpen && !disabled && (
        <div className={styles.dropdownOverlay}>
          <div className={styles.optionsList}>
            {filteredOptions.length > 0 ? (
              filteredOptions.map((option) => {
                const isSelected = value.includes(option.value);
                return (
                  <div
                    key={option.value}
                    className={cn(
                      styles.optionItem,
                      isSelected && styles.optionItemSelected,
                    )}
                    onClick={() => toggleOption(option.value)}
                  >
                    <div className={styles.optionLeft}>
                      <span
                        className={cn(
                          styles.optionCheckbox,
                          isSelected && styles.optionCheckboxChecked,
                        )}
                      >
                        {isSelected && <Check size={11} strokeWidth={3} />}
                      </span>
                      <span className={styles.optionTitle}>{option.label}</span>
                    </div>
                    {option.description && (
                      <span className={styles.optionDescription}>
                        {option.description}
                      </span>
                    )}
                  </div>
                );
              })
            ) : !canCreate ? (
              <div className={styles.emptyState}>暂无可选项</div>
            ) : null}

            {/* 允许创建新选项按钮 */}
            {canCreate && (
              <div className={styles.createOption} onClick={handleCreateNew}>
                <Plus size={13} />
                <span className={styles.createOptionPrompt}>新建标签：</span>
                <span className={styles.createOptionValue}>
                  {searchKeyword.trim()}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
