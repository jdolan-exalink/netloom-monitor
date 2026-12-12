package monitoring

import "testing"

func TestNormalizeIfaceKey(t *testing.T) {
	if normalizeIfaceKey("GigabitEthernet 1/0/3") != normalizeIfaceKey("gigabitethernet103") {
		t.Error("expected interface key normalization to ignore case, spaces and slashes")
	}
	if normalizeIfaceKey("ether1-WAN") != normalizeIfaceKey("ether1_wan") {
		t.Error("expected dash and underscore to normalize identically")
	}
}
