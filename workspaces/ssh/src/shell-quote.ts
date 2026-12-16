/** Quotes values for a POSIX shell, for the commands of `LegacySsh.exec`. */
export interface ShellQuote {
  /**
   * The value in single quotes, a quote inside it closed, escaped and opened again: the shell
   * reads it as one word, with nothing expanded (`$`, a backquote, `*`), e.g.
   * `ssh.exec('ls ' + shellQuote.of(folder))`.
   */
  of(value: string): string;
}

class ShellQuoteImpl implements ShellQuote {
  of(value: string): string {
    return `'${value.replaceAll("'", `'\\''`)}'`;
  }
}

/** Quotes values for a POSIX shell, for a command of `LegacySsh.exec`. */
export const shellQuote: ShellQuote = new ShellQuoteImpl();
