import { type NextRequest, NextResponse } from 'next/server'
import { buildSystemPrompt, OPENAI_TOOLS } from '@aedifex/editor/ai/prompt'
import {
  validateChatRequest,
  describeChatRequestError,
  extractChatMessageText,
} from '@aedifex/editor/ai/contracts'
import { AI_CHAT_MAX_TOKENS } from '../config'

// ============================================================================
// API Route Handler
// ============================================================================

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  // Shared validator: role whitelist + length limits + tool_call_id check.
  // OSS and SaaS routes use the same contract to prevent silent drift.
  const result = validateChatRequest(body)
  if (!result.ok) {
    return NextResponse.json(
      { error: describeChatRequestError(result.error), code: result.error },
      { status: 400 },
    )
  }
  const { messages, catalogSummary, sceneContext, roomPresetSummary } = result.value

  const systemPrompt = buildSystemPrompt(catalogSummary, sceneContext, roomPresetSummary)
  const upstreamMessages = [
    { role: 'system' as const, content: systemPrompt },
    ...messages.map((message) => {
      const rawMsg = message as typeof message & {
        name?: string
        tool_calls?: unknown
      }
      if (message.role === 'tool' && message.tool_call_id) {
        const toolMsg: Record<string, unknown> = { role: 'tool' as const, content: extractChatMessageText(message.content), tool_call_id: message.tool_call_id }
        if (rawMsg.name) toolMsg.name = rawMsg.name
        return toolMsg
      }
      if (message.role === 'user') return { role: 'user' as const, content: message.content }
      const assistantMsg: Record<string, unknown> = { role: 'assistant' as const, content: extractChatMessageText(message.content) }
      if (rawMsg.tool_calls) assistantMsg.tool_calls = rawMsg.tool_calls
      return assistantMsg
    }),
  ]
  const taskflowUrl = process.env.AI_TASKFLOW_URL ?? 'http://127.0.0.1:8000'
  try {
    const upstream = await fetch(`${taskflowUrl.replace(/\/$/, '')}/api/aedifex/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ messages: upstreamMessages, tools: OPENAI_TOOLS, max_tokens: AI_CHAT_MAX_TOKENS, temperature: 0.7 }),
      signal: request.signal,
    })
    if (!upstream.ok || !upstream.body) {
      const detail = await upstream.text().catch(() => '')
      return NextResponse.json({ error: detail || 'AI TaskFlow did not provide an AI response.' }, { status: upstream.status || 502 })
    }
    return new Response(upstream.body, { headers: { 'Content-Type': upstream.headers.get('content-type') ?? 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' } })
  } catch (error) {
    if ((error as { name?: string }).name === 'AbortError' || request.signal.aborted) return new Response(null, { status: 499 })
    console.error('AI TaskFlow bridge error:', error)
    return NextResponse.json({ error: 'AI TaskFlow is unavailable. Start the backend and configure a provider.' }, { status: 502 })
  }
}
