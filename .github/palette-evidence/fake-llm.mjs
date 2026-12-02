// Stub DeepSeek endpoint for local captures: a /models listing and one streamed Messages reply.
import { createServer } from 'node:http'

const port = Number(process.argv[2] ?? 18149)
const listing = {
  object: 'list',
  data: [{
    id: 'deepseek-flash', object: 'model', owned_by: 'deepseek', name: 'DeepSeek-V4.1-Flash',
    context_window: 1_048_576, max_output_tokens: 393_216, input_modalities: ['text', 'image'], output_modalities: ['text'],
    effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
    api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history' } },
  }],
}
const reply = [
  'Here is a short summary of the palette change.',
  '',
  '## What changes',
  '',
  '- **Grounds** move to neutral greys: `#131316` page, `#17181c` sidebar.',
  '- **Surfaces** use `#1b1c21` and `#212229`.',
  '- **Hairlines** become white at 8% and 14% alpha.',
  '',
  '```ts',
  "export const ground = '#131316'",
  '```',
  '',
  '> Body text stays above 9:1 contrast on the page ground.',
].join('\n')

const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    console.log(req.method, req.url)
    if (req.url.startsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(listing))
      return
    }
    if (req.url.includes('/messages')) {
      let model = 'deepseek-flash'
      try { model = JSON.parse(body).model ?? model } catch { /* keep default */ }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const usage = { input_tokens: 1200, output_tokens: 80 }
      sse(res, 'message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } } })
      sse(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
      sse(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } })
      sse(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      sse(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage })
      sse(res, 'message_stop', { type: 'message_stop' })
      res.end()
      return
    }
    res.writeHead(404); res.end()
  })
}).listen(port, '127.0.0.1', () => console.log(`fake llm on ${port}`))
