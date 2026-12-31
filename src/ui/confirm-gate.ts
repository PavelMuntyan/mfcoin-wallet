/**
 * One confirmation at a time: while the password or a biometric prompt is being answered, nothing else can
 * confirm the same card, and an answer that comes when the card is gone is thrown away.
 */
export function createConfirmGate() {
  let running = false;
  let shown = false;
  return {
    show(): void { shown = true; },
    hide(): void { shown = false; },
    /** `confirm` is asked for after the answer, so it belongs to what is on the screen then; undefined: no longer allowed. */
    async run(answer: () => Promise<string> | string, confirm: () => ((password: string) => Promise<void> | void) | undefined): Promise<'confirmed' | 'ignored' | 'changed'> {
      if (running) return 'ignored';
      running = true;
      try {
        const password = await answer();
        if (!shown) return 'ignored';
        const go = confirm();
        if (!go) return 'changed';
        await go(password);
        return 'confirmed';
      } finally {
        running = false;
      }
    }
  };
}
