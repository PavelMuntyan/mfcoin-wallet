import { useState } from 'react';

interface Props { value: string; label: string; className: string; ariaLabel?: string }

export default function CopyButton({ value, label, className, ariaLabel }: Props) {
  const [copied, setCopied] = useState('');
  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(value);
    setTimeout(() => setCopied(''), 1200);
  }
  return <button className={className} type="button" onClick={copy} title={value} aria-label={copied === value ? undefined : ariaLabel}>{copied === value ? 'Copied' : label}</button>;
}
