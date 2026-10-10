/** Only an error's name and message reach logs: git stderr and response bodies never do (S-Sug3). */
export function describeError(error: unknown): { name: string; message: string } {
  return error instanceof Error ? { name: error.name, message: error.message.slice(0, 300) } : { name: 'Error', message: String(error).slice(0, 300) };
}
