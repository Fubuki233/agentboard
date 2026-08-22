import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import MarkdownContent, { type MarkdownContentProps } from './MarkdownContent'

type MarkdownDocumentContentProps = Omit<MarkdownContentProps, 'variant' | 'rehypePlugins'>

export default function MarkdownDocumentContent(props: MarkdownDocumentContentProps) {
  return (
    <MarkdownContent
      {...props}
      variant="document"
      rehypePlugins={[rehypeRaw, rehypeSanitize]}
    />
  )
}
