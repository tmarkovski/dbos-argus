<script lang="ts">
  // JSON with its keys set off from its values. Anything else is shown as it is.
  let { text, class: className = "" }: { text: string; class?: string } = $props();

  // Every key is an element, so a huge value would take the browser seconds.
  const LONGEST = 200_000;
  const KEY = /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"/g;

  type Token = { text: string; key: boolean };
  const tokens = $derived.by((): Token[] => {
    const plain = [{ text, key: false }];
    if (text.length > LONGEST || !/^\s*[[{]/.test(text)) return plain;
    try {
      JSON.parse(text);
    } catch {
      return plain;
    }
    const out: Token[] = [];
    let from = 0;
    for (const match of text.matchAll(KEY)) {
      const end = match.index + match[0].length;
      if (!/^\s*:/.test(text.slice(end, end + 8))) continue;
      out.push({ text: text.slice(from, match.index), key: false }, { text: match[0], key: true });
      from = end;
    }
    out.push({ text: text.slice(from), key: false });
    return out;
  });
</script>

<pre
  class="code text-ink-2 {className}">{#each tokens as token, i (i)}{#if token.key}<span class="text-ink font-medium"
        >{token.text}</span
      >{:else}{token.text}{/if}{/each}</pre>
