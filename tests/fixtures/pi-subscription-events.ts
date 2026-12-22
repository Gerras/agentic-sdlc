/** Creates a provider-native SSE stream with a single completed assistant response. */
export function completion(withUsage: boolean, completed: boolean) {
  const item = {
    id: "msg_test",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "READY", annotations: [] }],
  };
  const usage = {
    input_tokens: 12,
    output_tokens: 3,
    total_tokens: 15,
    input_tokens_details: { cached_tokens: 2 },
    output_tokens_details: { reasoning_tokens: 1 },
  };
  const events = [
    {
      type: "response.created",
      response: {
        id: "resp_test",
        status: "in_progress",
        usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
      },
    },
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, status: "in_progress", content: [] },
    },
    {
      type: "response.content_part.added",
      output_index: 0,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "READY" },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_test",
        status: completed ? "completed" : "in_progress",
        output: [item],
        ...(withUsage ? { usage } : {}),
      },
    },
  ];
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}
