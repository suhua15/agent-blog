'use client';

import { useState, useMemo } from 'react';
import Prism from 'prismjs';
import { Copy, Check } from 'lucide-react';
import styles from './index.module.css';

// 预载常用语言语法分词器
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-yaml';

interface AskCodeBlockProps {
  code: string;
  language?: string;
}

export default function AskCodeBlock({ code, language = '' }: AskCodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const normalizedLanguage = useMemo(() => {
    const lang = language.trim().toLowerCase();
    if (!lang) return 'text';
    if (lang === 'js') return 'javascript';
    if (lang === 'ts') return 'typescript';
    if (lang === 'sh' || lang === 'shell') return 'bash';
    if (lang === 'py') return 'python';
    if (lang === 'yml') return 'yaml';
    return lang;
  }, [language]);

  const highlightedHtml = useMemo(() => {
    const grammar = Prism.languages[normalizedLanguage];
    if (grammar) {
      try {
        return Prism.highlight(code, grammar, normalizedLanguage);
      } catch {
        // 分词失败时优雅降级为纯文本
      }
    }
    // 未知语言或纯文本，转义 HTML
    return code
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }, [code, normalizedLanguage]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch (err) {
      console.error('复制代码失败:', err);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <span className={styles.languageLabel}>{normalizedLanguage}</span>
        <button
          type="button"
          className={`${styles.copyButton} ${copied ? styles.copied : ''}`}
          onClick={handleCopy}
          title="复制代码"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className={styles.codeBody}>
        <code dangerouslySetInnerHTML={{ __html: highlightedHtml }} />
      </pre>
    </div>
  );
}
