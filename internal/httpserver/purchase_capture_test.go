package httpserver

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/boubonming/portfolio-dashboard/internal/auth"
	"github.com/boubonming/portfolio-dashboard/internal/domain"
	"github.com/boubonming/portfolio-dashboard/internal/store"
	"golang.org/x/crypto/bcrypt"
)

type purchaseWireCapture struct {
	Source             string                `json:"source"`
	OverviewNoSnapshot purchaseHTTPResponse  `json:"overview_no_snapshot"`
	OverviewSnapshot   purchaseHTTPResponse  `json:"overview_snapshot"`
	OverviewAfter      purchaseHTTPResponse  `json:"overview_after_create"`
	Create             purchaseHTTPResponse  `json:"create"`
	Replay             purchaseHTTPResponse  `json:"replay"`
	Requests           []purchaseHTTPRequest `json:"requests"`
	Durable            purchaseDurableState  `json:"durable"`
}

type purchaseHTTPResponse struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers"`
	Body    json.RawMessage   `json:"body"`
}

type purchaseHTTPRequest struct {
	Method         string `json:"method"`
	Path           string `json:"path"`
	Body           string `json:"body,omitempty"`
	Origin         string `json:"origin,omitempty"`
	ContentType    string `json:"content_type,omitempty"`
	CSRFToken      string `json:"csrf_token,omitempty"`
	IfMatch        string `json:"if_match,omitempty"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
}

type purchaseLotObservation struct {
	ID           string `json:"id"`
	InstrumentID string `json:"instrument_id"`
	Quantity     string `json:"quantity"`
	UnitCost     string `json:"unit_cost"`
	CostBasis    string `json:"cost_basis"`
	Currency     string `json:"currency"`
	CreatedAt    string `json:"created_at"`
	RemovedAt    string `json:"removed_at"`
}

type purchaseDurableState struct {
	ExistingLotID        string                 `json:"existing_lot_id"`
	ExistingLotQuantity  string                 `json:"existing_lot_quantity"`
	ExistingLotBefore    purchaseLotObservation `json:"existing_lot_before"`
	ExistingLotAfter     purchaseLotObservation `json:"existing_lot_after"`
	ExistingLotUnchanged bool                   `json:"existing_lot_unchanged"`
	NewLotID             string                 `json:"new_lot_id"`
	LotCount             int                    `json:"lot_count"`
	AuditCount           int                    `json:"audit_count"`
	ActivityCount        int                    `json:"activity_count"`
	ReceiptCount         int                    `json:"receipt_count"`
	PortfolioRevision    int                    `json:"portfolio_revision"`
	ReplayBodyEqual      bool                   `json:"replay_body_equal"`
	ReplayETagEqual      bool                   `json:"replay_etag_equal"`
}

func TestPurchaseRealSQLiteHTTPCapturesDecodeAndReplayInvariants(t *testing.T) {
	ctx := context.Background()
	database := apiFixture(t)
	defer database.Close()

	hash, err := bcrypt.GenerateFromPassword([]byte("fixture-only-value"), bcrypt.MinCost+6)
	if err != nil {
		t.Fatal(err)
	}
	handler, err := NewHandlerWithAuth(database, auth.Config{
		Username: "fixture-user", PasswordHash: string(hash),
		SessionSecret: base64.StdEncoding.EncodeToString([]byte("purchase-capture-session-secret-123456789")),
		PublicOrigin:  "https://example.test", CookieSecure: true, SessionTTL: time.Hour,
	})
	if err != nil {
		t.Fatal(err)
	}
	loginBody := `{"username":"fixture-user","password":"fixture-only-value"}`
	login := httptest.NewRequest(http.MethodPost, "https://example.test/api/v1/auth/login", strings.NewReader(loginBody))
	login.Header.Set("Content-Type", "application/json")
	login.Header.Set("Origin", "https://example.test")
	loginResponse := httptest.NewRecorder()
	handler.ServeHTTP(loginResponse, login)
	if loginResponse.Code != http.StatusOK || len(loginResponse.Result().Cookies()) != 1 {
		t.Fatalf("login status=%d body=%s", loginResponse.Code, loginResponse.Body.String())
	}
	var session struct {
		CSRFToken string `json:"csrf_token"`
	}
	if err := json.Unmarshal(loginResponse.Body.Bytes(), &session); err != nil || session.CSRFToken == "" {
		t.Fatalf("login session=%s err=%v", loginResponse.Body.String(), err)
	}
	cookie := loginResponse.Result().Cookies()[0]

	captureResponse := func(response *httptest.ResponseRecorder) purchaseHTTPResponse {
		body := append([]byte(nil), response.Body.Bytes()...)
		var decoded any
		if err := json.Unmarshal(body, &decoded); err != nil {
			t.Fatalf("response status=%d is not JSON: %v", response.Code, err)
		}
		canonical, err := json.Marshal(decoded)
		if err != nil {
			t.Fatal(err)
		}
		return purchaseHTTPResponse{
			Status: response.Code,
			Headers: map[string]string{
				"Cache-Control": response.Header().Get("Cache-Control"),
				"Content-Type":  response.Header().Get("Content-Type"),
				"ETag":          response.Header().Get("ETag"),
				"Location":      response.Header().Get("Location"),
			},
			Body: canonical,
		}
	}
	requests := make([]purchaseHTTPRequest, 0, 5)
	doRequest := func(method, path, body, etag, key string) purchaseHTTPResponse {
		request := httptest.NewRequest(method, "https://example.test"+path, strings.NewReader(body))
		request.AddCookie(cookie)
		request.Header.Set("Origin", "https://example.test")
		request.Header.Set("X-CSRF-Token", session.CSRFToken)
		if body != "" {
			request.Header.Set("Content-Type", "application/json")
		}
		if etag != "" {
			request.Header.Set("If-Match", etag)
		}
		if key != "" {
			request.Header.Set("Idempotency-Key", key)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		requests = append(requests, purchaseHTTPRequest{
			Method: method, Path: path, Body: body, Origin: request.Header.Get("Origin"),
			ContentType: request.Header.Get("Content-Type"), CSRFToken: request.Header.Get("X-CSRF-Token"), IfMatch: request.Header.Get("If-Match"),
			IdempotencyKey: request.Header.Get("Idempotency-Key"),
		})
		return captureResponse(response)
	}

	observeExistingLot := func() purchaseLotObservation {
		var observation purchaseLotObservation
		var removedAt sql.NullString
		if err := database.DB.QueryRow(`SELECT id,instrument_id,quantity,unit_cost,cost_basis,currency,created_at,removed_at FROM lots WHERE id=?`, "lot-api").Scan(&observation.ID, &observation.InstrumentID, &observation.Quantity, &observation.UnitCost, &observation.CostBasis, &observation.Currency, &observation.CreatedAt, &removedAt); err != nil {
			t.Fatal(err)
		}
		if removedAt.Valid {
			observation.RemovedAt = removedAt.String
		}
		return observation
	}

	existingBefore := observeExistingLot()
	noSnapshot := doRequest(http.MethodGet, "/api/v1/portfolios/portfolio-api/overview?currency=MYR", "", "", "")
	if noSnapshot.Status != http.StatusOK || noSnapshot.Headers["ETag"] != `"portfolio-api-0"` {
		t.Fatalf("no-snapshot capture=%+v", noSnapshot)
	}
	var noSnapshotOverview domain.PortfolioOverview
	if err := json.Unmarshal(noSnapshot.Body, &noSnapshotOverview); err != nil {
		t.Fatal(err)
	}
	if noSnapshotOverview.Snapshot.State != "no_snapshot" || len(noSnapshotOverview.Holdings) != 1 || noSnapshotOverview.Holdings[0].InstrumentID != "instrument-api" {
		t.Fatalf("no-snapshot overview=%+v", noSnapshotOverview)
	}

	if _, err := database.CreateSnapshot(ctx, snapshotRequestForPurchase()); err != nil {
		t.Fatal(err)
	}
	snapshot := doRequest(http.MethodGet, "/api/v1/portfolios/portfolio-api/overview?currency=MYR", "", "", "")
	if snapshot.Status != http.StatusOK || snapshot.Headers["ETag"] != `"portfolio-api-0"` {
		t.Fatalf("snapshot capture=%+v", snapshot)
	}
	var snapshotOverview domain.PortfolioOverview
	if err := json.Unmarshal(snapshot.Body, &snapshotOverview); err != nil {
		t.Fatal(err)
	}
	if snapshotOverview.Snapshot.State != "complete" || len(snapshotOverview.Holdings) != 1 || snapshotOverview.Holdings[0].InstrumentID != "instrument-api" {
		t.Fatalf("snapshot overview=%+v", snapshotOverview)
	}

	body := `{"instrument":{"instrument_id":"instrument-api"},"quantity":"1.5","unit_cost":"10.00","cost_basis":"15.00","currency":"USD"}`
	key := "purchase-capture-key-000001"
	create := doRequest(http.MethodPost, "/api/v1/portfolios/portfolio-api/holdings", body, `"portfolio-api-0"`, key)
	if create.Status != http.StatusCreated || create.Headers["ETag"] != `"portfolio-api-1"` {
		t.Fatalf("create capture=%+v", create)
	}
	var receipt struct {
		Holding struct {
			HoldingID    string `json:"holding_id"`
			InstrumentID string `json:"instrument_id"`
			Quantity     string `json:"quantity"`
			UnitCost     string `json:"unit_cost"`
			CostBasis    string `json:"cost_basis"`
			Currency     string `json:"currency"`
		} `json:"holding"`
		Result            string `json:"result"`
		PortfolioRevision int    `json:"portfolio_revision"`
	}
	if err := json.Unmarshal(create.Body, &receipt); err != nil {
		t.Fatal(err)
	}
	if receipt.Result != "applied" || receipt.Holding.InstrumentID != "instrument-api" || receipt.Holding.Quantity != "1.5" || receipt.Holding.UnitCost != "10.00" || receipt.Holding.CostBasis != "15.00" || receipt.Holding.Currency != "USD" || receipt.PortfolioRevision != 1 {
		t.Fatalf("receipt=%+v", receipt)
	}

	replay := doRequest(http.MethodPost, "/api/v1/portfolios/portfolio-api/holdings", body, `"portfolio-api-0"`, key)
	if replay.Status != http.StatusCreated || string(replay.Body) != string(create.Body) || replay.Headers["ETag"] != create.Headers["ETag"] {
		t.Fatalf("replay capture=%+v create=%+v", replay, create)
	}
	existingAfter := observeExistingLot()
	if existingAfter != existingBefore {
		t.Fatalf("original lot changed across create/replay: before=%+v after=%+v", existingBefore, existingAfter)
	}
	after := doRequest(http.MethodGet, "/api/v1/portfolios/portfolio-api/overview?currency=MYR", "", "", "")
	if after.Status != http.StatusOK {
		t.Fatalf("after overview=%+v", after)
	}
	var afterOverview domain.PortfolioOverview
	if err := json.Unmarshal(after.Body, &afterOverview); err != nil {
		t.Fatal(err)
	}
	if len(afterOverview.Holdings) != 2 || afterOverview.Snapshot.State != "stale" {
		t.Fatalf("after overview=%+v", afterOverview)
	}
	foundNew := false
	for _, holding := range afterOverview.Holdings {
		if holding.LotID == receipt.Holding.HoldingID && holding.InstrumentID == "instrument-api" && holding.Quantity == "1.5" {
			foundNew = true
		}
	}
	if !foundNew {
		t.Fatalf("new lot missing from after overview=%+v", afterOverview.Holdings)
	}

	var durable purchaseDurableState
	durable.ExistingLotID = existingBefore.ID
	durable.ExistingLotQuantity = existingBefore.Quantity
	durable.ExistingLotBefore = existingBefore
	durable.ExistingLotAfter = existingAfter
	durable.ExistingLotUnchanged = existingBefore == existingAfter
	durable.NewLotID = receipt.Holding.HoldingID
	for query, destination := range map[string]*int{
		`SELECT COUNT(*) FROM lots WHERE portfolio_id=?`:                                                &durable.LotCount,
		`SELECT COUNT(*) FROM audit_events WHERE action='holding_created'`:                              &durable.AuditCount,
		`SELECT COUNT(*) FROM activity_events WHERE action='holding_created'`:                           &durable.ActivityCount,
		`SELECT COUNT(*) FROM holding_mutation_idempotency WHERE portfolio_id=? AND operation='create'`: &durable.ReceiptCount,
	} {
		if strings.Contains(query, "portfolio_id=?") {
			err = database.DB.QueryRow(query, "portfolio-api").Scan(destination)
		} else {
			err = database.DB.QueryRow(query).Scan(destination)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := database.DB.QueryRow(`SELECT holdings_revision FROM portfolios WHERE id=?`, "portfolio-api").Scan(&durable.PortfolioRevision); err != nil {
		t.Fatal(err)
	}
	durable.ReplayBodyEqual = string(create.Body) == string(replay.Body)
	durable.ReplayETagEqual = create.Headers["ETag"] == replay.Headers["ETag"]
	if durable.LotCount != 2 || durable.AuditCount != 1 || durable.ActivityCount != 1 || durable.ReceiptCount != 1 || durable.PortfolioRevision != 1 || !durable.ReplayBodyEqual || !durable.ReplayETagEqual {
		t.Fatalf("durable state=%+v", durable)
	}
	if len(requests) != 5 || requests[2].Origin != "https://example.test" || requests[2].CSRFToken != session.CSRFToken || requests[2].IfMatch != `"portfolio-api-0"` || requests[2].IdempotencyKey != key || requests[3].Body != body || requests[3].CSRFToken != session.CSRFToken {
		t.Fatalf("captured request headers=%+v", requests)
	}

	capture := purchaseWireCapture{Source: "real isolated SQLite + authenticated HTTP handler; bodies decoded with internal/domain and consumed by the frontend App fixture", OverviewNoSnapshot: noSnapshot, OverviewSnapshot: snapshot, OverviewAfter: after, Create: create, Replay: replay, Requests: requests, Durable: durable}
	if output := os.Getenv("PURCHASE_CAPTURE_OUTPUT"); output != "" {
		encoded, err := json.MarshalIndent(capture, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(output), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(output, append(encoded, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func snapshotRequestForPurchase() store.SnapshotRequest {
	return store.SnapshotRequest{PortfolioID: "portfolio-api", ReportingCurrency: "MYR", CalculationVersion: "purchase.capture.v1", AsOf: time.Now().UTC(), MaxAge: 2 * time.Hour}
}
