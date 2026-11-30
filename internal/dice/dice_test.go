package dice

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGenerate(t *testing.T) {
	ds := []int{2, 4, 6, 8, 10, 12, 20, 100}
	seen := map[int]bool{}
	for k := 0; k < 200; k++ {
		rs, e := generate(ds)
		if e != nil {
			t.Fatal(e)
		}
		for i, v := range rs {
			if v < 1 || v > ds[i] {
				t.Fatalf("d%d returned %d", ds[i], v)
			}
		}
		seen[rs[0]] = true
	}
	if len(seen) != 2 {
		t.Fatal("d2 did not produce both faces")
	}
}
func TestValidation(t *testing.T) {
	for _, in := range []Input{{}, {Dice: []int{3}}, {Dice: make([]int, 101)}, {Dice: []int{6}, Title: strings.Repeat("а", 121)}} {
		if valid(&in) == nil {
			t.Fatalf("accepted invalid input: %+v", in)
		}
	}
	in := Input{Dice: []int{6, 6, 20}, Title: "  тест  "}
	if err := valid(&in); err != nil || in.Title != "тест" {
		t.Fatalf("%+v %v", in, err)
	}
}
func TestRejectInjectedResults(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/dice/api/roll", strings.NewReader(`{"dice":[20],"results":[20]}`))
	var in Input
	if decode(w, r, &in) || w.Code != 400 {
		t.Fatal("accepted results")
	}
	var e map[string]string
	if json.Unmarshal(w.Body.Bytes(), &e) != nil || e["error"] == "" {
		t.Fatal("invalid error")
	}
}
func TestCrossSiteMutation(t *testing.T) {
	s := &Service{}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "/dice/api/roll", strings.NewReader(`{}`))
	s.route(w, r)
	if w.Code != 403 {
		t.Fatalf("status %d", w.Code)
	}
}
