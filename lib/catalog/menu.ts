/** What the model menu says when it has nothing to list. A search miss is the only "no match". */
export function modelMenuNotice(input: {
  matching: number;
  query: string;
  loading: boolean;
  failed: boolean;
}): string | null {
  if (input.matching > 0) return null;
  if (input.query.trim()) return "No models match";
  if (input.loading) return "Loading models";
  if (input.failed) return "Models didn't load";
  return "Loading models";
}
