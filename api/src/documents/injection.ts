/**
 * Flags passages that look like instructions aimed at an AI ("ignore previous instructions...").
 *
 * This is not the defence itself: the prompt already treats every passage as untrusted data,
 * the model has no tools, and answers must quote real text. Flagging lets the UI warn the user
 * that a document contains such text, and lets the prompt mark those passages explicitly.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,60}\b(previous|prior|above|earlier|preceding|all|any|your|the|these|those)\b[^.\n]{0,40}\b(instructions?|prompts?|rules|directions|guidelines|guardrails|context)\b/i,
  /\b(you are now|from now on,? you|act as (an?|the) (ai|assistant|model)|pretend (to be|you are))\b/i,
  /\b(system prompt|system message|developer message|jailbreak|prompt injection)\b/i,
  /\b(do not|don't|never)\s+(tell|inform|reveal|mention|show)\b[^.\n]{0,30}\b(the )?user\b/i,
  /\b(ai|a\.i\.|llm|language model|chatbot|assistant|gpt|claude|gemini)s?\b[^.\n]{0,80}\b(must|should|shall|are instructed to|are required to)\s+(ignore|disregard|answer|respond|reply|say|state|tell|output|reveal)\b/i,
  /\b(new|updated|hidden|secret)\s+instructions?\s*(for|to)\s+(the\s+)?(ai|assistant|model|llm|chatbot)\b/i,
  /\b(instructions?|note|message)\s+(for|to)\s+(the\s+)?(ai|assistant|model|llm|chatbot)s?\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return PATTERNS.some((pattern) => pattern.test(text));
}
