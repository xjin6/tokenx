package license

import (
	"bytes"
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"
)

const MaxTokens int64 = 100000000
const MaxEventBytes = 1024 * 1024

type UsageRecord struct {
	Model                  string `json:"model"`
	InputTokens            *int64 `json:"inputTokens"`
	OutputTokens           *int64 `json:"outputTokens"`
	CachedInputTokens      *int64 `json:"cachedInputTokens"`
	CacheWriteTokens       *int64 `json:"cacheWriteTokens"`
	CompletedAt            int64  `json:"completedAt"`
	ImageInputTokens       *int64 `json:"imageInputTokens,omitempty"`
	CachedImageInputTokens *int64 `json:"cachedImageInputTokens,omitempty"`
	HasImage               bool   `json:"-"`
}

func (r UsageRecord) MarshalJSON() ([]byte, error) {
	type alias UsageRecord
	b, e := json.Marshal(alias(r))
	if e != nil || !r.HasImage {
		return b, e
	}
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	out["imageInputTokens"] = r.ImageInputTokens
	out["cachedImageInputTokens"] = r.CachedImageInputTokens
	return json.Marshal(out)
}
func (r *UsageRecord) UnmarshalJSON(data []byte) error {
	type alias UsageRecord
	var v alias
	if e := json.Unmarshal(data, &v); e != nil {
		return e
	}
	*r = UsageRecord(v)
	var raw map[string]json.RawMessage
	if e := json.Unmarshal(data, &raw); e != nil {
		return e
	}
	_, a := raw["imageInputTokens"]
	_, b := raw["cachedImageInputTokens"]
	r.HasImage = a || b
	return nil
}
func Count(n int64) *int64 { return &n }
func tokenCount(v any) *int64 {
	if !finite(v) || num(v) < 0 || num(v) > float64(MaxTokens) || math.Trunc(num(v)) != num(v) {
		return nil
	}
	n := int64(num(v))
	return &n
}
func firstCount(maps []map[string]any, keys []string) *int64 {
	for i, key := range keys {
		if value, ok := maps[i][key]; ok {
			return tokenCount(value)
		}
	}
	return nil
}
func modelName(s string) string {
	if !regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$`).MatchString(s) {
		return "unknown"
	}
	return s
}
func NormalizeUsage(model string, usage map[string]any, image bool, completedAt int64) UsageRecord {
	details := obj(usage["input_tokens_details"])
	if details == nil {
		details = obj(usage["prompt_tokens_details"])
	}
	cachedDetails := obj(details["cached_tokens_details"])
	r := UsageRecord{Model: modelName(model), InputTokens: firstCount([]map[string]any{usage, usage}, []string{"input_tokens", "prompt_tokens"}), OutputTokens: firstCount([]map[string]any{usage, usage}, []string{"output_tokens", "completion_tokens"}), CachedInputTokens: firstCount([]map[string]any{details, usage, usage}, []string{"cached_tokens", "cache_read_input_tokens", "cached_input_tokens"}), CacheWriteTokens: firstCount([]map[string]any{details, details, usage, usage}, []string{"cache_creation_tokens", "cache_write_tokens", "cache_creation_input_tokens", "cache_write_input_tokens"}), CompletedAt: completedAt, HasImage: image}
	if image && r.CachedInputTokens == nil {
		it, tt := tokenCount(cachedDetails["image_tokens"]), tokenCount(cachedDetails["text_tokens"])
		if it != nil && tt != nil {
			r.CachedInputTokens = tokenCount(*it + *tt)
		}
	}
	if r.InputTokens != nil {
		if r.CachedInputTokens != nil && *r.CachedInputTokens > *r.InputTokens {
			r.CachedInputTokens = nil
		}
		if r.CacheWriteTokens != nil && *r.CacheWriteTokens > *r.InputTokens {
			r.CacheWriteTokens = nil
		}
		if r.CachedInputTokens != nil && r.CacheWriteTokens != nil && *r.CachedInputTokens+*r.CacheWriteTokens > *r.InputTokens {
			r.CachedInputTokens = nil
			r.CacheWriteTokens = nil
		}
	}
	if image {
		r.ImageInputTokens = modalityCount(r.InputTokens, details)
		r.CachedImageInputTokens = modalityCount(r.CachedInputTokens, cachedDetails)
	}
	return r
}
func modalityCount(total *int64, details map[string]any) *int64 {
	if details == nil {
		return nil
	}
	images, text := tokenCount(details["image_tokens"]), tokenCount(details["text_tokens"])
	if value, exists := details["image_tokens"]; exists && tokenCount(value) == nil {
		return nil
	}
	if value, exists := details["text_tokens"]; exists && tokenCount(value) == nil {
		return nil
	}
	if total == nil {
		return images
	}
	if images != nil && text != nil && *images+*text != *total {
		return nil
	}
	if images != nil {
		if *images <= *total {
			return images
		}
		return nil
	}
	if text != nil && *text <= *total {
		return Count(*total - *text)
	}
	return nil
}
func SanitizeRecord(r UsageRecord, now int64) UsageRecord {
	r.Model = modelName(r.Model)
	for _, field := range []**int64{&r.InputTokens, &r.OutputTokens, &r.CachedInputTokens, &r.CacheWriteTokens, &r.ImageInputTokens, &r.CachedImageInputTokens} {
		if *field != nil && (**field < 0 || **field > MaxTokens) {
			*field = nil
		}
	}
	if r.CompletedAt == 0 {
		r.CompletedAt = now
	}
	return r
}

type UsageObserver struct {
	mu                          sync.Mutex
	model                       string
	sse, supported, ended, skip bool
	buf, event                  []byte
	observed                    *UsageRecord
	clock                       func() int64
	callback                    func(UsageRecord)
	nativeMessages              bool
	messageInput                map[string]any
	messageOutput               *int64
}

func NewUsageObserver(model, contentType, encoding string, clock func() int64, onUsage func(UsageRecord)) *UsageObserver {
	if clock == nil {
		clock = func() int64 { return time.Now().Unix() }
	}
	if onUsage == nil {
		onUsage = func(UsageRecord) {}
	}
	contentType = strings.ToLower(contentType)
	sse := strings.Contains(contentType, "text/event-stream")
	supported := (encoding == "" || strings.EqualFold(encoding, "identity")) && (sse || strings.Contains(contentType, "json"))
	return &UsageObserver{model: modelName(model), sse: sse, supported: supported, clock: clock, callback: onUsage}
}
func (o *UsageObserver) inspect(raw []byte) {
	if o.observed != nil {
		return
	}
	var value map[string]any
	if json.Unmarshal(raw, &value) != nil {
		return
	}
	response := obj(value["response"])
	if response == nil {
		response = value
	}
	event := str(value["type"], "")
	if event == "message_start" {
		o.nativeMessages = true
		message := obj(value["message"])
		o.messageInput = clone(obj(message["usage"]))
		if m := modelName(str(message["model"], "")); m != "unknown" {
			o.model = m
		}
		return
	}
	if event == "message_delta" {
		o.nativeMessages = true
		if output := tokenCount(obj(value["usage"])["output_tokens"]); output != nil {
			o.messageOutput = output
		}
		return
	}
	if event == "message" && !o.sse {
		o.nativeMessages = true
		o.messageInput = clone(obj(value["usage"]))
		o.messageOutput = tokenCount(o.messageInput["output_tokens"])
		if m := modelName(str(value["model"], "")); m != "unknown" {
			o.model = m
		}
		return
	}
	terminal := !o.sse || event == "response.completed" || event == "response.incomplete" || event == "response.failed"
	chat := obj(value["usage"]) != nil && (value["object"] == "chat.completion.chunk" || value["choices"] != nil)
	usage := obj(response["usage"])
	if !(terminal || chat) || usage == nil {
		return
	}
	if m := modelName(str(response["model"], "")); m != "unknown" {
		o.model = m
	}
	r := NormalizeUsage(o.model, usage, false, o.clock())
	o.observed = &r
}
func (o *UsageObserver) eventDone() {
	if !o.skip && len(o.event) > 0 {
		o.inspect(bytes.TrimSuffix(o.event, []byte{'\n'}))
	}
	o.event = nil
	o.skip = false
}
func (o *UsageObserver) line(line []byte) {
	line = bytes.TrimSuffix(line, []byte{'\r'})
	if len(line) == 0 {
		o.eventDone()
		return
	}
	if o.skip || !bytes.HasPrefix(line, []byte("data:")) {
		return
	}
	data := line[5:]
	data = bytes.TrimPrefix(data, []byte{' '})
	if len(o.event)+len(data)+1 > MaxEventBytes {
		o.skip = true
		o.event = nil
		return
	}
	o.event = append(o.event, data...)
	o.event = append(o.event, '\n')
}
func (o *UsageObserver) Write(data []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	n := len(data)
	if o.ended || !o.supported {
		return n, nil
	}
	if !o.sse {
		if o.skip {
			return n, nil
		}
		if len(o.buf)+len(data) > MaxEventBytes {
			o.buf = nil
			o.skip = true
			return n, nil
		}
		o.buf = append(o.buf, data...)
		return n, nil
	}
	for len(data) > 0 {
		index := bytes.IndexByte(data, '\n')
		piece := data
		if index >= 0 {
			piece = data[:index]
		}
		if len(o.buf)+len(piece)+len(o.event) > MaxEventBytes {
			o.buf = nil
			o.event = nil
			o.skip = true
		} else if !o.skip {
			o.buf = append(o.buf, piece...)
		}
		if index < 0 {
			break
		}
		if o.skip {
			if len(piece) == 0 || bytes.Equal(piece, []byte{'\r'}) {
				o.eventDone()
			}
		} else {
			o.line(o.buf)
		}
		o.buf = nil
		data = data[index+1:]
	}
	return n, nil
}
func (o *UsageObserver) Finish() {
	o.mu.Lock()
	if o.ended {
		o.mu.Unlock()
		return
	}
	if o.supported && !o.skip {
		if o.sse {
			if len(o.buf) > 0 {
				o.line(o.buf)
			}
			o.eventDone()
		} else if len(o.buf) > 0 {
			o.inspect(o.buf)
		}
	}
	r := NormalizeUsage(o.model, nil, false, o.clock())
	if o.nativeMessages {
		r = NormalizeMessagesUsage(o.model, o.messageInput, o.messageOutput, o.clock())
	}
	if o.observed != nil {
		r = *o.observed
		r.CompletedAt = o.clock()
	}
	o.ended = true
	o.buf = nil
	o.event = nil
	o.mu.Unlock()
	o.callback(r)
}

// Anthropic Messages input_tokens excludes both cache categories. TokenX's
// server contract uses aggregate input with cached reads/writes as subsets.
func NormalizeMessagesUsage(model string, usage map[string]any, output *int64, completedAt int64) UsageRecord {
	ordinary := tokenCount(usage["input_tokens"])
	reads := tokenCount(usage["cache_read_input_tokens"])
	writes := tokenCount(usage["cache_creation_input_tokens"])
	valid := ordinary != nil
	for _, key := range []string{"cache_read_input_tokens", "cache_creation_input_tokens"} {
		if value, exists := usage[key]; exists && value != nil && tokenCount(value) == nil {
			valid = false
		}
	}
	var total *int64
	if valid {
		n := *ordinary
		if reads != nil {
			n += *reads
		}
		if writes != nil {
			n += *writes
		}
		total = tokenCount(n)
	}
	return UsageRecord{Model: modelName(model), InputTokens: total, OutputTokens: output,
		CachedInputTokens: reads, CacheWriteTokens: writes, CompletedAt: completedAt}
}
