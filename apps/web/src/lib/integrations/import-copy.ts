/** §11.4: the submit's replacement text when the brief can't fit even with descriptions shortened. */
export const tooLargeMessage = (length: number) =>
  `Create project: not available. The task titles and your note alone come to ${length.toLocaleString('en-US')} characters, over the 20,000 limit, even with descriptions shortened. Remove some tasks or shorten the note.`;
