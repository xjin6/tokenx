package bridge

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestClassifyPayloadOverflow(t *testing.T) {
	for _, tt := range []struct {
		name   string
		status int
		body   string
		want   payloadOverflow
	}{
		{"copilot", 400, `{"error":{"code":"invalid_request_body","message":"too many images: maximum allowed for model gemini-4-carbon is 10, got 13"}}`, payloadOverflow{"images", 10}},
		{"mislabelled403image", 403, `{"error":{"code":"invalid_request_body","message":"Too many images in request (max 50)"}}`, payloadOverflow{"images", 50}},
		{"imagecount", 422, `{"error":{"message":"Image count 7 exceeds limit 4 per request."}}`, payloadOverflow{"images", 4}},
		{"atmost", 400, `{"error":{"message":"A request may carry at most 8 images."}}`, payloadOverflow{"images", 8}},
		{"maximum", 400, `{"message":"Maximum of 12 images per request."}`, payloadOverflow{"images", 12}},
		{"upto", 400, `{"error":{"message":"Up to 5 input images are allowed."}}`, payloadOverflow{"images", 5}},
		{"unknowncount", 400, `{"error":{"code":"too_many_images","message":"Image count exceeded."}}`, payloadOverflow{"images", 0}},
		{"sizeunitnotcount", 400, `{"error":{"message":"Too many images (max 50 MB)"}}`, payloadOverflow{"images", 0}},
		{"zeroimages", 400, `{"error":{"message":"At most 0 images are allowed"}}`, payloadOverflow{}},
		{"badcount", 400, `{"error":{"message":"Too many images (max 999999999999999999999999)"}}`, payloadOverflow{"images", 0}},
		{"generic413", 413, `<html>Request Entity Too Large</html>`, payloadOverflow{"bytes", 0}},
		{"empty413", 413, ``, payloadOverflow{"bytes", 0}},
		{"explicit403bytes", 403, `{"error":{"message":"Payload too large"}}`, payloadOverflow{"bytes", 0}},
		{"explicit403code", 403, `{"error":{"code":"request_body_too_large"}}`, payloadOverflow{"bytes", 0}},
		{"flat403code", 403, `{"code":"request_body_too_large"}`, payloadOverflow{"bytes", 0}},
		{"string403code", 403, `{"error":"payload_too_large"}`, payloadOverflow{"bytes", 0}},
		{"explicit403plain", 403, `request body too large`, payloadOverflow{"bytes", 0}},
		{"bufferlimit", 400, `{"error":{"message":"Failed to buffer the request body: length limit exceeded"}}`, payloadOverflow{"bytes", 0}},
		{"genuine403", 403, `{"error":{"code":"model_access_denied","message":"You do not have access to this model"}}`, payloadOverflow{}},
		{"ambiguous403", 403, `{"error":"Forbidden"}`, payloadOverflow{}},
		{"permissionwithpayload", 403, `{"error":{"type":"permission_error","message":"Payload too large"}}`, payloadOverflow{}},
		{"flatpermissionwithpayload", 403, `{"code":"permission_denied","message":"Payload too large"}`, payloadOverflow{}},
		{"flatpermissionwithimagecount", 403, `{"type":"permission_error","message":"Maximum 50 images"}`, payloadOverflow{}},
		{"stringpermission413", 413, `{"error":"permission_denied","message":"Payload too large"}`, payloadOverflow{}},
		{"outerpermissionnestedbytes", 413, `{"code":"permission_denied","error":{"code":"payload_too_large","message":"Payload too large"}}`, payloadOverflow{}},
		{"outerbytesnestedpermission", 413, `{"code":"payload_too_large","error":{"code":"permission_denied","message":"Payload too large"}}`, payloadOverflow{}},
		{"outerpermissionmessagenestedbytes", 413, `{"message":"Access denied","error":{"code":"payload_too_large","message":"Payload too large"}}`, payloadOverflow{}},
		{"outerindividualnestedbytes", 413, `{"code":"image_too_large","error":{"code":"payload_too_large","message":"Payload too large"}}`, payloadOverflow{}},
		{"outerbytesnestedindividual", 413, `{"code":"payload_too_large","error":{"code":"image_too_large","message":"Image is too large"}}`, payloadOverflow{}},
		{"responsepermission", 413, `{"error":{"code":"payload_too_large"},"response":{"error":{"type":"permission_error","message":"Payload too large"}}}`, payloadOverflow{}},
		{"authwithpayload", 403, `{"error":{"message":"Invalid API key; request body too large"}}`, payloadOverflow{}},
		{"policy", 400, `{"error":{"code":"content_policy_violation","message":"Too many images"}}`, payloadOverflow{}},
		{"individualcode413", 413, `{"error":{"code":"image_too_large","message":"Attachment rejected"}}`, payloadOverflow{}},
		{"individual413", 413, `{"error":{"message":"Image is too large; maximum size is 50 MB"}}`, payloadOverflow{}},
		{"individualmaximum", 400, `{"error":{"message":"Each image exceeds the maximum of 20 MB"}}`, payloadOverflow{}},
		{"invalidimage", 400, `{"error":{"code":"invalid_image","message":"Too many images"}}`, payloadOverflow{}},
		{"invaliddata413", 413, `{"error":{"message":"The image data you provided does not represent a valid image"}}`, payloadOverflow{}},
		{"sizeisnotcount", 400, `{"error":{"message":"Image size exceeds limit 50 MB"}}`, payloadOverflow{}},
		{"successnotrefusal", 200, `{"error":{"code":"too_many_images"}}`, payloadOverflow{}},
		{"servererror", 503, `{"error":{"message":"Payload too large"}}`, payloadOverflow{}},
		{"auth401", 401, `{"error":{"message":"Payload too large"}}`, payloadOverflow{}},
		{"unrelated400", 400, `{"error":{"message":"Invalid request parameter"}}`, payloadOverflow{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if got := classifyPayloadOverflow(tt.status, []byte(tt.body)); got != tt.want {
				t.Fatalf("got %#v, want %#v", got, tt.want)
			}
		})
	}
	if got := classifyPayloadOverflow(413, bytes.Repeat([]byte("x"), int(MaxProxyErrorBytes)+1)); got.kind != "" {
		t.Fatal("oversized error body classified", got)
	}
}

func historyImage(label string) object {
	return object{"type": "input_image", "image_url": "data:image/png;base64," + strings.Repeat(label, 600), "detail": "original"}
}

func historyMessage(role string, parts ...any) object {
	return object{"type": "message", "role": role, "content": parts}
}

func historyImageFixture() object {
	return object{"model": "gpt-test", "stream": true, "metadata": object{"large_integer": json.Number("9007199254740993")},
		"tools": []any{object{"type": "function", "name": "inspect", "parameters": object{"type": "object"}}},
		"input": []any{
			historyMessage("user", object{"type": "input_text", "text": "Keep the first instruction exactly."}, historyImage("oldA")),
			object{"type": "function_call", "id": "call-old", "call_id": "old", "name": "inspect", "arguments": `{"example":{"type":"input_image","image_url":"literal tool argument"}}`},
			object{"type": "function_call_output", "call_id": "old", "output": []any{object{"type": "input_text", "text": "Preserve tool output."}, historyImage("oldTool")}},
			historyMessage("assistant", object{"type": "output_text", "text": "Earlier answer."}),
			historyMessage("user", object{"type": "input_text", "text": "Current task and newest picture."}, historyImage("newest")),
			object{"type": "function_call", "call_id": "current", "name": "inspect", "arguments": "{}"},
			object{"type": "function_call_output", "call_id": "current", "output": []any{object{"type": "input_text", "text": "Current tool output."}, historyImage("newTool")}},
		}}
}

func decodeHistoryImageFixture(t *testing.T, data []byte) object {
	t.Helper()
	var got object
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&got); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestReduceHistoricalImagesPreservesCurrentTurnAndAllOtherFields(t *testing.T) {
	fixture := historyImageFixture()
	raw := jsonBytes(fixture)
	original := append([]byte(nil), raw...)
	next, removed := reduceHistoricalImages(raw, payloadOverflow{"images", 2})
	if removed != 2 || !bytes.Equal(raw, original) {
		t.Fatalf("removed=%d, original modified=%t", removed, !bytes.Equal(raw, original))
	}
	want := decodeHistoryImageFixture(t, raw)
	input := arr(want["input"])
	arr(obj(input[0])["content"])[1] = object{"type": "input_text", "text": historicalImageOmission}
	arr(obj(input[2])["output"])[1] = object{"type": "input_text", "text": historicalImageOmission}
	if got := decodeHistoryImageFixture(t, next); !reflect.DeepEqual(got, want) {
		t.Fatal("fields other than the two old images changed")
	}
	if !strings.Contains(string(next), "9007199254740993") || !strings.Contains(string(next), "No image summary was generated") {
		t.Fatal("large integer or honest omission marker lost")
	}
}

func TestReduceHistoricalImagesUsesOldestFirstAndKeepsCallMetadata(t *testing.T) {
	fixture := historyImageFixture()
	old := obj(arr(obj(arr(fixture["input"])[0])["content"])[1])
	old["cache_control"] = object{"type": "ephemeral"}
	tool := obj(arr(fixture["input"])[2])
	tool["type"] = "custom_tool_call_output"
	tool["name"] = "inspect_custom"
	tool["id"] = "custom-output-id"
	next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 3})
	if removed != 1 {
		t.Fatal("did not remove only the oldest excess image", removed)
	}
	got := decodeHistoryImageFixture(t, next)
	first := obj(arr(obj(arr(got["input"])[0])["content"])[1])
	if first["type"] != "input_text" || nested(first, "cache_control", "type") != "ephemeral" {
		t.Fatal("oldest image replacement did not retain cache control")
	}
	if !reflect.DeepEqual(obj(arr(got["input"])[2]), decodeHistoryImageFixture(t, jsonBytes(tool))) {
		t.Fatal("a tool result that fits changed")
	}
	next, removed = reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 2})
	if removed != 2 || nested(obj(arr(decodeHistoryImageFixture(t, next)["input"])[2]), "call_id") != "old" {
		t.Fatal("custom tool output shape was not preserved")
	}
}

func TestReduceHistoricalImagesByteAndUnknownCountRecovery(t *testing.T) {
	raw := jsonBytes(historyImageFixture())
	for _, kind := range []string{"bytes", "images"} {
		next, removed := reduceHistoricalImages(raw, payloadOverflow{kind: kind})
		if removed != 2 || len(next) >= len(raw) {
			t.Fatal(kind, "did not reduce old image content", removed)
		}
	}
	fixture := object{"input": []any{historyMessage("user", object{"type": "input_image", "file_id": "f1"}), historyMessage("assistant", object{"type": "output_text", "text": "OK"}), historyMessage("user", object{"type": "input_text", "text": "new"})}}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{kind: "bytes"}); next != nil || removed != 0 {
		t.Fatal("byte retry would increase the request size")
	}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{kind: "images"}); next == nil || removed != 1 {
		t.Fatal("file image should count even when its marker increases wire size")
	}
}

func TestReduceHistoricalImagesProtectsMultipartUserAndFollowingTools(t *testing.T) {
	fixture := historyImageFixture()
	input := arr(fixture["input"])
	input = append(input[:4], append([]any{historyMessage("user", historyImage("newFirst")), historyMessage("developer", object{"type": "input_text", "text": "context"})}, input[4:]...)...)
	fixture["input"] = input
	next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 3})
	if removed != 2 {
		t.Fatal("earlier turn did not reduce", removed)
	}
	got := decodeHistoryImageFixture(t, next)
	for i := 4; i < len(input); i++ {
		if !reflect.DeepEqual(arr(got["input"])[i], decodeHistoryImageFixture(t, jsonBytes(obj(input[i])))) {
			t.Fatalf("protected item %d changed", i)
		}
	}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 2}); next != nil || removed != 0 {
		t.Fatal("protected multipart input alone exceeds cap; must not retry")
	}
}

func TestReduceHistoricalImagesHonorsExplicitTurnIDs(t *testing.T) {
	old := historyMessage("user", historyImage("old"))
	old["internal_chat_message_metadata_passthrough"] = object{"turn_id": "old-turn"}
	current := historyMessage("user", historyImage("new"))
	current["internal_chat_message_metadata_passthrough"] = object{"turn_id": "current-turn"}
	fixture := object{"input": []any{old, current}}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 1}); next == nil || removed != 1 {
		t.Fatal("explicit old/current provenance did not split compacted user history")
	}
	old["internal_chat_message_metadata_passthrough"] = object{"turn_id": "current-turn"}
	fixture["input"] = []any{old, historyMessage("assistant", object{"type": "output_text", "text": "mid-turn commentary"}), current}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 1}); next != nil || removed != 0 {
		t.Fatal("same-turn image before commentary must stay protected")
	}
	delete(old, "internal_chat_message_metadata_passthrough")
	delete(current, "internal_chat_message_metadata_passthrough")
	fixture["input"] = []any{old, current}
	if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 1}); next != nil || removed != 0 {
		t.Fatal("untagged adjacent user inputs are ambiguous and must stay intact")
	}
}

func TestReduceHistoricalImagesRejectsUnsafeShapes(t *testing.T) {
	for _, tt := range []struct {
		name string
		edit func(object)
	}{
		{"hiddenprevious", func(v object) { v["previous_response_id"] = "resp-secret" }},
		{"hiddenconversation", func(v object) { v["conversation"] = object{"id": "conv-hidden"} }},
		{"reference", func(v object) { v["input"] = append(arr(v["input"]), object{"type": "item_reference", "id": "hidden"}) }},
		{"unknownimageslot", func(v object) {
			v["input"] = append(arr(v["input"]), object{"type": "future_output", "content": []any{historyImage("opaque")}})
		}},
		{"topimage", func(v object) { v["input"] = append(arr(v["input"]), historyImage("top")) }},
		{"invalidimage", func(v object) { delete(obj(arr(obj(arr(v["input"])[0])["content"])[1]), "image_url") }},
		{"chatshape", func(v object) { obj(arr(obj(arr(v["input"])[0])["content"])[1])["type"] = "image_url" }},
		{"ambiguouscontent", func(v object) { obj(arr(v["input"])[0])["content"] = object{"image": historyImage("nested")} }},
	} {
		t.Run(tt.name, func(t *testing.T) {
			fixture := historyImageFixture()
			tt.edit(fixture)
			if next, removed := reduceHistoricalImages(jsonBytes(fixture), payloadOverflow{"images", 2}); next != nil || removed != 0 {
				t.Fatal("unsafe request was modified")
			}
		})
	}
	for _, raw := range []string{`null`, `{}`, `{"input":"text"}`, `{"input":[]}`, `{"input":[{"role":"assistant","content":[]}]}`, string(jsonBytes(historyImageFixture())) + `{}`} {
		if next, removed := reduceHistoricalImages([]byte(raw), payloadOverflow{"images", 2}); next != nil || removed != 0 {
			t.Fatal("invalid or non-Responses request modified")
		}
	}
	for _, overflow := range []payloadOverflow{{}, {kind: "other"}, {kind: "images", imageLimit: 10}} {
		if next, removed := reduceHistoricalImages(jsonBytes(historyImageFixture()), overflow); next != nil || removed != 0 {
			t.Fatal("unnecessary recovery", overflow)
		}
	}
}
