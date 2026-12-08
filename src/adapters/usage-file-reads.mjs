const readers = new Set(["read", "readfile", "notebookread", "open_file", "read_file", "view_file", "view_image",
  "get_file_contents", "read_text_file", "read_multiple_files"]);

export function isFileReadTool(name) {
  return typeof name === "string" && readers.has(name.trim().toLowerCase().split(/__|\./).at(-1));
}

// Recognize simple file reads from the recorded command, including T3's
// quoted shell wrapper. No command is run and no referenced path is opened.
export function isFileReadCommand(command) {
  if (typeof command !== "string") return false;
  const text = command.trim();
  const wrapped = /^(?:\/(?:usr\/)?bin\/)?(?:bash|sh|zsh)\s+-l?c\s+(['"])(.*)\1$/.exec(text);
  const body = wrapped ? wrapped[2] : text;
  if (/[|;&><`$\n\r\\]/.test(body)) return false;
  const words = body.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
  const [program, ...args] = words.map(word => word.replace(/^(['"])(.*)\1$/, "$2"));
  if (program === "sed") {
    if (args.shift() !== "-n" || !/^\d+(?:,\d+)?p$/.test(args.shift() ?? "")) return false;
  } else if (program === "head" || program === "tail") {
    if (args[0] === "-n" || args[0] === "-c") {
      args.shift();
      if (!/^\d+$/.test(args.shift() ?? "")) return false;
    } else if (/^-\d+$/.test(args[0])) args.shift();
  } else if (program !== "cat") return false;
  if (args[0] === "--") args.shift();
  return args.length > 0 && args.every(path => path.length > 0 && !path.startsWith("-"));
}
