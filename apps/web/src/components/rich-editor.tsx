"use client";
import { forwardRef, useEffect, useImperativeHandle } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import { Bold, Heading2, Italic, Link2, List, ListOrdered, Redo2, Undo2 } from "lucide-react";
import { cn } from "@/components/ui";

/**
 * True when the HTML uses things the visual editor can't hold (inline styles, classes, tables, divs,
 * spans, images, <style>). Loading such HTML into the editor and saving would strip that styling.
 */
export function hasCustomHtml(html: string) {
  return /<(table|div|span|style|img|center|font|button|td|section|hr)\b|\s(style|class|bgcolor|align)\s*=/i.test(html);
}
export const STRIP_WARNING =
  "The visual editor can't keep this email's own styling (button colours, layout, fonts). Switching will remove it. Switch anyway?";

export interface RichEditorHandle {
  insertText: (text: string) => void;
  insertHtml: (html: string) => void;
}

export const RichEditor = forwardRef<RichEditorHandle, { value: string; onChange: (html: string) => void; placeholder?: string; editable?: boolean }>(
  function RichEditor({ value, onChange, placeholder, editable = true }, ref) {
    const editor = useEditor({
      immediatelyRender: false,
      editable,
      extensions: [
        StarterKit.configure({ heading: { levels: [2] }, codeBlock: false, code: false, blockquote: false, horizontalRule: false, strike: false }),
        Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: null, target: null } }),
        Placeholder.configure({ placeholder: placeholder ?? "Write your email…" }),
      ],
      content: value,
      onUpdate: ({ editor }) => onChange(editor.isEmpty ? "" : editor.getHTML()),
    });

    useEffect(() => {
      if (editor && value !== editor.getHTML() && !(value === "" && editor.isEmpty)) {
        editor.commands.setContent(value, false);
      }
    }, [value, editor]);

    useEffect(() => {
      editor?.setEditable(editable);
    }, [editable, editor]);

    useImperativeHandle(ref, () => ({
      insertText: (text) => editor?.chain().focus().insertContent(text).run(),
      insertHtml: (html) => editor?.chain().focus().insertContent(html).run(),
    }));

    if (!editor) return <div className="h-72 rounded-md border border-border" />;
    const Btn = ({ on, active, title, children }: { on: () => void; active?: boolean; title: string; children: React.ReactNode }) => (
      <button type="button" title={title} onClick={on} className={cn("rounded p-1.5 hover:bg-muted", active && "bg-muted text-primary")}>
        {children}
      </button>
    );
    return (
      <div className="rounded-md border border-border bg-white">
        {editable ? (
          <div className="flex flex-wrap items-center gap-0.5 border-b border-border px-1.5 py-1">
            <Btn title="Bold" on={() => editor.chain().focus().toggleBold().run()} active={editor.isActive("bold")}><Bold className="h-4 w-4" /></Btn>
            <Btn title="Italic" on={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive("italic")}><Italic className="h-4 w-4" /></Btn>
            <Btn title="Heading" on={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} active={editor.isActive("heading")}><Heading2 className="h-4 w-4" /></Btn>
            <Btn title="Bullet list" on={() => editor.chain().focus().toggleBulletList().run()} active={editor.isActive("bulletList")}><List className="h-4 w-4" /></Btn>
            <Btn title="Numbered list" on={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive("orderedList")}><ListOrdered className="h-4 w-4" /></Btn>
            <Btn
              title="Link"
              active={editor.isActive("link")}
              on={() => {
                const prev = editor.getAttributes("link").href as string | undefined;
                const url = window.prompt("Link URL (empty to remove)", prev ?? "https://");
                if (url === null) return;
                if (!url) editor.chain().focus().unsetLink().run();
                else editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
              }}
            >
              <Link2 className="h-4 w-4" />
            </Btn>
            <span className="mx-1 h-5 w-px bg-border" />
            <Btn title="Undo" on={() => editor.chain().focus().undo().run()}><Undo2 className="h-4 w-4" /></Btn>
            <Btn title="Redo" on={() => editor.chain().focus().redo().run()}><Redo2 className="h-4 w-4" /></Btn>
          </div>
        ) : null}
        <EditorContent editor={editor} />
      </div>
    );
  },
);
