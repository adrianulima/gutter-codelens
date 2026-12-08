import {
  Command,
  commands,
  Range,
  TextEditor,
  TextEditorDecorationType,
  Uri,
  window,
} from "vscode";
import { executeCodeLensProvider, executeReferenceProvider } from "./codelens";
import { getLensSvgDecorationType } from "./svg";
import { debounce, getDocumentSymbols, extractFunctionLines } from "./utils";

type TEditorState = {
  decorations: TextEditorDecorationType[];
  commands: Map<number, Command | undefined>;
};

const editorsMap = new Map<TextEditor, TEditorState>();

// Commands that language extensions attach to their "N references" CodeLens.
// Some extensions wrap the built-in command in their own instead of using it directly.
const referenceCommands = new Set([
  "editor.action.showReferences",
  "roslyn.client.peekReferences", // C# (ms-dotnettools.csharp)
  "rust-analyzer.showReferences", // Rust (rust-analyzer)
  "java.show.references", // Java (redhat.java)
]);

function getEditorStateByUri(uri: Uri) {
  for (const [key, value] of editorsMap.entries()) {
    if (key.document.uri.toString() === uri.toString()) {
      return { editor: key, state: value };
    }
  }
}

export const getLineCommand = (uri: Uri, line: number) => {
  return getEditorStateByUri(uri)?.state.commands.get(line);
};

export function disposeEditorStateByUri(uri: Uri) {
  const editorState = getEditorStateByUri(uri);
  if (!editorState) {
    return;
  }

  editorState.state.decorations.forEach((d) =>
    editorState.editor.setDecorations(d, []),
  );
  editorState.state.decorations = [];
  editorState.state.commands.clear();
  editorsMap.delete(editorState.editor);
}

export function removeDecorationsAndCommands() {
  editorsMap.forEach((editorState, editor) => {
    editorState.decorations.forEach((d) => editor.setDecorations(d, []));
    editorState.decorations = [];
    editorState.commands.clear();
  });

  editorsMap.clear();
}

const updateContext = (ranges: { [key: string]: Range[] }) => {
  commands.executeCommand(
    "setContext",
    "gutter-codelens.referenceLines",
    Object.values(ranges)
      .flat()
      .map((r: Range) => r.start.line + 1),
  );

  if (ranges["lens"]?.length) {
    commands.executeCommand(
      "setContext",
      "gutter-codelens.lensLines",
      ranges["lens"].map((r: Range) => r.start.line + 1),
    );
  }
};

const initOrGetEditorState = (editor: TextEditor) => {
  let editorState = editorsMap.get(editor);
  if (!editorState) {
    editorState = {
      decorations: [],
      commands: new Map<number, Command | undefined>(),
    };
    editorsMap.set(editor, editorState);
  }
  return editorState;
};

export async function updateDecorationsForEditor(activeEditor: TextEditor) {
  try {
    const [lens, symbols] = await Promise.all([
      executeCodeLensProvider(activeEditor.document.uri),
      getDocumentSymbols(activeEditor.document.uri),
    ]);

    const functionLines = extractFunctionLines(symbols);
    const ranges: Record<string, Range[]> = {};
    const editorState = initOrGetEditorState(activeEditor);

    for (const l of lens) {
      editorState.commands.set(l.range.start.line, l.command);

      let key = "lens";
      const isReferenceCommand =
        referenceCommands.has(l.command?.command ?? "") ||
        (l.command?.command === "" && l.command?.title.startsWith("0"));

      if (isReferenceCommand) {
        try {
          const references = await executeReferenceProvider(
            activeEditor.document.uri,
            l.range,
          );

          const externalReferences = references.filter(
            (r) =>
              !(
                r.uri.path === activeEditor.document.uri.path &&
                r.range.start.isEqual(l.range.start)
              ),
          );

          key = externalReferences.length.toString();

          if (functionLines.has(l.range.start.line)) {
            console.debug(
              `Function/method at line ${l.range.start.line + 1} has ${key} references`,
            );
          }
        } catch (error) {
          console.error(
            `Failed to execute reference provider for line ${l.range.start.line + 1}:`,
            error,
          );
          key = "lens";
        }
      }

      if (!ranges[key]) {
        ranges[key] = [];
      }
      ranges[key].push(l.range);
    }

    editorState.decorations.forEach((d) => activeEditor.setDecorations(d, []));
    editorState!.decorations = [];

    for (const [key, rangesArray] of Object.entries(ranges)) {
      const svgDecorationType = getLensSvgDecorationType(key);
      editorState.decorations.push(svgDecorationType);
      activeEditor.setDecorations(svgDecorationType, rangesArray);
    }

    updateContext(ranges);
  } catch (error) {
    console.error("Failed to update decorations:", error);
  }
}

export const updateDecorations = () => {
  if (window.activeTextEditor) {
    updateDecorationsForEditor(window.activeTextEditor);
  }
};

export const debouncedUpdateDecorations = debounce(updateDecorations);
