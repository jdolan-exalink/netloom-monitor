package discovery

import "testing"

func TestExpandCIDR(t *testing.T) {
	ips, err := ExpandCIDR("192.168.10.0/30")
	if err != nil {
		t.Fatalf("ExpandCIDR: %v", err)
	}
	if len(ips) != 2 || ips[0] != "192.168.10.1" || ips[1] != "192.168.10.2" {
		t.Fatalf("unexpected /30 expansion: %v", ips)
	}
	single, err := ExpandCIDR("10.0.0.1")
	if err != nil || len(single) != 1 || single[0] != "10.0.0.1" {
		t.Fatalf("single IP failed: %v %v", single, err)
	}
	if _, err := ExpandCIDR("10.0.0.0/16"); err == nil {
		t.Error("expected /16 to be rejected for safety")
	}
}

func TestVendorFromOUIAndTemplates(t *testing.T) {
	if got := VendorFromOUI("18:fd:74:c5:46:8d"); got != "MikroTik" {
		t.Errorf("OUI MikroTik = %q", got)
	}
	if got := VendorFromOUI("3c:2a:f4:3a:ff:10"); got != "Brother" {
		t.Errorf("OUI Brother = %q", got)
	}
	if tpl := inferTemplate(DiscoveredHost{OpenPorts: []int{9100}}); tpl != "printer" {
		t.Errorf("inferTemplate printer = %q", tpl)
	}
	if tpl := inferTemplate(DiscoveredHost{OpenPorts: []int{8291}}); tpl != "mikrotik_router" {
		t.Errorf("inferTemplate mikrotik = %q", tpl)
	}
	if _, ok := FindTemplate("mikrotik_router"); !ok {
		t.Error("expected mikrotik_router template")
	}
}
