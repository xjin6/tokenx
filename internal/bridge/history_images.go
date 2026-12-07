package bridge

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// An overflow is learned from a definite upstream refusal, never from a model
// catalog's legacy max_prompt_images value or a guessed universal image limit.
type payloadOverflow struct {
	kind       string
	imageLimit int
}

var imageLimitPatterns = []*regexp.Regexp{
	regexp.MustCompile(`(?i)too many images:\s*maximum allowed for model\s+\S+\s+is\s+(\d+)\b`),
	regexp.MustCompile(`(?i)\b(?:at most|up to|no more than|maximum(?:\s+of)?|max(?:imum)?(?:\s+allowed)?)\s*[:=]?\s*(\d+)\s+(?:input\s+|prompt\s+)?images?\b`),
	regexp.MustCompile(`(?i)\bimages?(?:\s+count)?[^\r\n]{0,80}?\b(?:max(?:imum)?(?:\s+allowed)?(?:\s+(?:is|of))?|limit(?:\s+(?:is|of))?)\s*[:=(]?\s*(\d+)\b`),
	regexp.MustCompile(`(?i)\bmaximum(?:\s+number)?\s+of\s+images\s*(?:is|:|=)?\s*(\d+)\b`),
}

var imageCountRefusal = regexp.MustCompile(`(?i)\btoo many (?:input |prompt |url )?images\b|\bimage(?:s)?[ _-]+count\b[^\r\n]{0,80}\b(?:exceed|limit|maximum)\w*\b|\bimage[ _-]+limit[ _-]+exceeded\b`)
var individualImageRefusal = regexp.MustCompile(`(?i)\b(?:invalid|malformed|corrupt|unsupported)\s+(?:input\s+)?image\b|\bimage data you provided does not represent a valid image\b|\bimage\b[^\r\n]{0,40}\b(?:cannot|could not|failed to)\s+(?:be\s+)?decod\w*\b|\b(?:each|single|individual|one|an)\s+image\b[^\r\n]{0,80}\b(?:too large|too big|exceed|limit|maximum)\w*\b|\bimage\s+(?:(?:file|data)\s+)?(?:is\s+)?too\s+(?:large|big)\b|\bimage\s+(?:size|dimensions|resolution|width|height)\b[^\r\n]{0,80}\b(?:exceed|limit|maximum)\w*\b`)
var accessRefusal = regexp.MustCompile(`(?i)\b(?:unauthori[sz]ed|forbidden|permission denied|access denied|invalid api key|authentication failed|policy violation|content policy|insufficient quota|rate limit)\b`)
var bodySizeRefusal = regexp.MustCompile(`(?i)\b(?:payload|request(?:[ _-]+body)?|body|content[ _-]+length)(?:[ _-]+size)?[ _-]+(?:(?:is|was)[ _-]+)?too[ _-]+large\b|\b(?:request body|payload|content length)\b[^\r\n]{0,100}\b(?:exceeds?|exceeded|limit exceeded|maximum size)\b`)
var imageLimitSizeUnit = regexp.MustCompile(`(?i)^\s*(?:[kmgt]i?b|bytes?|pixels?|px)\b`)

// Keep permission/policy errors and invalid individual attachments intact. A
// 403 is recoverable only when its body explicitly describes payload/image count.
func classifyPayloadOverflow(status int, data []byte) payloadOverflow {
	if status != 400 && status != 403 && status != 413 && status != 422 || int64(len(data)) > MaxProxyErrorBytes {
		return payloadOverflow{}
	}
	message := strings.TrimSpace(string(data))
	codes, messages := []string{}, []string{}
	var body object
	if json.Unmarshal(data, &body) == nil && body != nil {
		message = ""
		// Vendors use flat, nested and string error envelopes. A denial in any
		// recognized layer takes precedence over a contradictory size message.
		for _, detail := range []object{body, obj(body["error"]), obj(nested(body, "response", "error"))} {
			if detail == nil {
				continue
			}
			codes = append(codes, strings.ToLower(str(detail["code"])), strings.ToLower(str(detail["type"])))
			if text := str(detail["message"]); text != "" {
				message = text
				messages = append(messages, text)
			}
		}
		if detail, ok := body["error"].(string); ok {
			codes = append(codes, strings.ToLower(strings.TrimSpace(detail)))
			messages = append(messages, detail)
			if message == "" {
				message = detail
			}
		}
	}
	messages = append(messages, message)
	for _, value := range codes {
		if contains([]string{"authentication_error", "permission_error", "permission_denied", "access_denied", "unauthorized", "forbidden", "model_access_denied", "insufficient_quota", "rate_limit_error", "content_policy_violation", "inference_hook_denied", "misalignment_policy_violation", "cyber_policy", "bio_policy"}, value) {
			return payloadOverflow{}
		}
		if contains([]string{"invalid_image", "invalid_image_format", "invalid_image_url", "invalid_image_data", "image_too_large", "image_size_exceeded", "image_dimensions_exceeded", "unsupported_image"}, value) {
			return payloadOverflow{}
		}
	}
	for _, message := range messages {
		if accessRefusal.MatchString(message) || individualImageRefusal.MatchString(message) {
			return payloadOverflow{}
		}
	}
	imageFailure, byteFailure := imageCountRefusal.MatchString(message), bodySizeRefusal.MatchString(message)
	for _, code := range codes {
		imageFailure = imageFailure || contains([]string{"too_many_images", "image_count_exceeded", "image_limit_exceeded", "max_images_exceeded"}, code)
		byteFailure = byteFailure || contains([]string{"payload_too_large", "request_body_too_large", "request_too_large", "request_size_exceeded"}, code)
	}
	for _, pattern := range imageLimitPatterns {
		if match := pattern.FindStringSubmatchIndex(message); match != nil {
			// A nearby size unit describes one image, not the image count. The
			// more specific individual-image checks above cover the usual forms.
			if imageLimitSizeUnit.MatchString(message[match[3]:]) {
				continue
			}
			limit, err := strconv.Atoi(message[match[2]:match[3]])
			if err == nil && limit == 0 {
				return payloadOverflow{} // No images are permitted; history cannot fix that.
			}
			if err == nil && limit > 0 && limit <= 1000000 {
				return payloadOverflow{kind: "images", imageLimit: limit}
			}
			imageFailure = true
		}
	}
	if imageFailure {
		return payloadOverflow{kind: "images"}
	}
	if status == 413 || byteFailure {
		return payloadOverflow{kind: "bytes"}
	}
	return payloadOverflow{}
}

const historicalImageOmission = "[Earlier image omitted from this request to fit the model service's image or payload limit. No image summary was generated. The original conversation was not modified; request the image again if its details are needed.]"

type historicalImagePart struct {
	parts    []any
	index    int
	eligible bool
}

func responsesUserMessage(item object) bool {
	return item["role"] == "user" && (item["type"] == nil || item["type"] == "message")
}

func responsesTurnID(item object) string {
	return strings.TrimSpace(str(nested(item, "internal_chat_message_metadata_passthrough", "turn_id")))
}

// reduceHistoricalImages makes a request copy, not a semantic summary and not a
// persisted conversation edit. Only known Responses image-content slots change;
// text, tools, call IDs and the latest user's attachments remain intact.
func reduceHistoricalImages(raw []byte, overflow payloadOverflow) ([]byte, int) {
	if overflow.kind != "images" && overflow.kind != "bytes" {
		return nil, 0
	}
	var body object
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if decoder.Decode(&body) != nil || body == nil || decoder.Decode(new(any)) != io.EOF {
		return nil, 0
	}
	// We cannot inspect server-owned history or safely account for its images.
	for _, field := range []string{"previous_response_id", "conversation"} {
		if value := body[field]; value != nil && value != "" {
			return nil, 0
		}
	}
	input, ok := body["input"].([]any)
	if !ok || len(input) == 0 {
		return nil, 0
	}
	latestUser := -1
	for i, value := range input {
		item := obj(value)
		if item == nil || item["type"] == "item_reference" || item["type"] == "input_image" {
			return nil, 0
		}
		if responsesUserMessage(item) {
			latestUser = i
		}
	}
	if latestUser < 0 {
		return nil, 0
	}
	// Consecutive user messages can be separate text/image pieces of one input.
	// Developer/system context between those pieces is not proof of a new turn.
	protectedStart := latestUser
	for i := latestUser - 1; i >= 0; i-- {
		item := obj(input[i])
		if responsesUserMessage(item) {
			protectedStart = i
			continue
		}
		if (item["type"] == nil || item["type"] == "message") && (item["role"] == "developer" || item["role"] == "system") {
			continue
		}
		break
	}
	latestTurn := responsesTurnID(obj(input[latestUser]))
	if latestTurn != "" {
		for i := 0; i < latestUser; i++ {
			if responsesTurnID(obj(input[i])) == latestTurn && i < protectedStart {
				protectedStart = i
			}
		}
	}
	images := []historicalImagePart{}
	eligibleCount := 0
	for i, value := range input {
		item := obj(value)
		itemType, role := str(item["type"]), str(item["role"])
		var content any
		switch {
		case (itemType == "" || itemType == "message") && role != "":
			content = item["content"]
		case itemType == "function_call_output" || itemType == "custom_tool_call_output":
			content = item["output"]
		default:
			// Unknown nested shapes are opaque. Do not remove images from tool
			// arguments, agent payloads, schemas or arbitrary JSON strings.
			if hasOpaqueResponsesImages(item) {
				return nil, 0
			}
			continue
		}
		parts, isArray := content.([]any)
		if !isArray {
			if content != nil {
				if _, isText := content.(string); !isText {
					return nil, 0
				}
			}
			continue
		}
		turnID := responsesTurnID(item)
		eligible := i < protectedStart
		if latestTurn != "" && turnID != "" {
			eligible = i < latestUser && turnID != latestTurn
		}
		// System/developer images remain instructions, and assistant images are
		// not interchangeable with user/tool input images.
		eligible = eligible && (responsesUserMessage(item) || itemType == "function_call_output" || itemType == "custom_tool_call_output")
		for j, value := range parts {
			part := obj(value)
			if part == nil {
				return nil, 0
			}
			if part["type"] != "input_image" {
				if hasOpaqueResponsesImages(part) {
					return nil, 0
				}
				continue
			}
			url, fileID := str(part["image_url"]), str(part["file_id"])
			if (url == "") == (fileID == "") {
				return nil, 0
			}
			images = append(images, historicalImagePart{parts: parts, index: j, eligible: eligible})
			if eligible {
				eligibleCount++
			}
		}
	}
	remove := eligibleCount
	if overflow.kind == "images" && overflow.imageLimit > 0 {
		remove = len(images) - overflow.imageLimit
		if remove > eligibleCount {
			return nil, 0 // The newest/protected attachments alone cannot fit.
		}
	}
	if remove <= 0 {
		return nil, 0
	}
	removed := 0
	for _, image := range images {
		if !image.eligible {
			continue
		}
		replacement := object{"type": "input_text", "text": historicalImageOmission}
		if cacheControl, exists := obj(image.parts[image.index])["cache_control"]; exists {
			replacement["cache_control"] = cacheControl
		}
		image.parts[image.index] = replacement
		removed++
		if removed == remove {
			break
		}
	}
	next, err := json.Marshal(body)
	if err != nil || (overflow.kind == "bytes" && len(next) >= len(raw)) {
		return nil, 0
	}
	return next, removed
}

// Limit recursive inspection to JSON structure, never textual JSON or data URLs.
// Unknown actual image slots make the count unsafe; opaque reasoning is retained.
func hasOpaqueResponsesImages(value any) bool {
	switch value := value.(type) {
	case map[string]any:
		if value["type"] == "input_image" || value["type"] == "image_url" || value["type"] == "image" {
			return true
		}
		for _, child := range value {
			if hasOpaqueResponsesImages(child) {
				return true
			}
		}
	case []any:
		for _, child := range value {
			if hasOpaqueResponsesImages(child) {
				return true
			}
		}
	}
	return false
}
