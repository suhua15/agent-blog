'use client';

import { DEFAULT_SUGGESTIONS } from '../constants';
import styles from '../index.module.css';

interface AskSuggestionChipsProps {
  onSend: (text: string) => void;
  disabled: boolean;
}

export default function AskSuggestionChips({ onSend, disabled }: AskSuggestionChipsProps) {
  return (
    <div className={styles.suggestionChips}>
      {DEFAULT_SUGGESTIONS.map((suggestion) => (
        <button
          key={suggestion}
          className={styles.suggestionButton}
          onClick={() => onSend(suggestion)}
          disabled={disabled}
        >
          {suggestion}
        </button>
      ))}
    </div>
  );
}
