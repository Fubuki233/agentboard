import type { Options as ReactMarkdownOptions } from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import MarkdownContent, { type MarkdownContentProps } from './MarkdownContent'

type MarkdownDocumentContentProps = Omit<MarkdownContentProps, 'variant' | 'rehypePlugins'>

const documentSanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ['className', 'language-math', 'math-inline', 'math-display'],
    ],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), 'file'],
    src: [...(defaultSchema.protocols?.src ?? []), 'file', 'data'],
  },
}

const documentRehypePlugins: ReactMarkdownOptions['rehypePlugins'] = [
  rehypeRaw,
  [rehypeSanitize, documentSanitizeSchema],
]

export default function MarkdownDocumentContent(props: MarkdownDocumentContentProps) {
  return (
    <MarkdownContent
      {...props}
      variant="document"
      rehypePlugins={documentRehypePlugins}
    />
  )
}
