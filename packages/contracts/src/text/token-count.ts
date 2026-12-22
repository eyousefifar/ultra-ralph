/** ~4 characters per token. Empty text is 0. The same count the meter and the rest of the app use. */
export function countTokens(text: string): number {
  if (text === "") return 0;
  return Math.ceil(text.length / 4);
}
