const API_BASE = typeof window !== 'undefined' ? window.location.origin : '';

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
}

async function fetchApi<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<ApiResponse<T>> {
  const url = new URL(endpoint, API_BASE).toString();

  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: response.statusText }));
      return {
        success: false,
        error: error.error || `HTTP ${response.status}`,
      };
    }

    const data = await response.json();
    return {
      success: true,
      data,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

export const giftPassesApi = {
  async createBatch(input: {
    merchant_id: string;
    plan_id?: string;
    quantity: number;
    months: number;
    unit_price: number;
    origin?: string;
  }) {
    return fetchApi('/api/gift-passes/create', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async confirmPayment(batchId: string, txHash: string) {
    return fetchApi('/api/gift-passes/confirm-payment', {
      method: 'POST',
      body: JSON.stringify({
        batch_id: batchId,
        tx_hash: txHash,
      }),
    });
  },

  async claim(code: string, walletAddress: string) {
    return fetchApi('/api/gift-passes/claim', {
      method: 'POST',
      body: JSON.stringify({
        code,
        wallet_address: walletAddress,
      }),
    });
  },

  async listPasses(merchantId: string, limit = 50, offset = 0) {
    return fetchApi(`/api/gift-passes?merchant_id=${merchantId}&limit=${limit}&offset=${offset}`, {
      method: 'GET',
    });
  },

  async revokeBatch(merchantId: string, batchId: string) {
    return fetchApi('/api/gift-passes/revoke', {
      method: 'POST',
      body: JSON.stringify({
        merchant_id: merchantId,
        batch_id: batchId,
      }),
    });
  },
};

export const notificationsApi = {
  async listNotifications(merchantId: string, limit = 50, offset = 0, unreadOnly = false) {
    return fetchApi(
      `/api/notifications?merchant_id=${merchantId}&limit=${limit}&offset=${offset}&unread_only=${unreadOnly}`,
      { method: 'GET' }
    );
  },

  async getUnreadCount(merchantId: string) {
    return fetchApi(`/api/notifications/unread-count?merchant_id=${merchantId}`, {
      method: 'GET',
    });
  },

  async markAsRead(merchantId: string, notificationId?: string, markAllRead = false) {
    return fetchApi('/api/notifications/mark-read', {
      method: 'POST',
      body: JSON.stringify({
        merchant_id: merchantId,
        notification_id: notificationId,
        mark_all_read: markAllRead,
      }),
    });
  },

  async deleteNotification(merchantId: string, notificationId: string) {
    return fetchApi(`/api/notifications/${notificationId}?merchant_id=${merchantId}`, {
      method: 'DELETE',
    });
  },

  async getPreferences(merchantId: string) {
    return fetchApi(`/api/notifications/preferences?merchant_id=${merchantId}`, {
      method: 'GET',
    });
  },

  async updatePreferences(merchantId: string, eventTypes: string[]) {
    return fetchApi('/api/notifications/preferences', {
      method: 'POST',
      body: JSON.stringify({
        merchant_id: merchantId,
        event_types: eventTypes,
      }),
    });
  },
};

export const churnSurveyApi = {
  async submitResponse(input: {
    merchant_id: string;
    subscriber_wallet: string;
    plan_id?: string;
    reason: string;
    comment?: string;
    retention_accepted?: boolean;
  }) {
    return fetchApi('/api/churn-survey/submit', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async getAggregates(
    merchantId: string,
    startDate?: string,
    endDate?: string
  ) {
    const params = new URLSearchParams({
      merchant_id: merchantId,
      ...(startDate && { start_date: startDate }),
      ...(endDate && { end_date: endDate }),
    });

    return fetchApi(`/api/churn-survey/aggregates?${params.toString()}`, {
      method: 'GET',
    });
  },

  async exportData(merchantId: string, startDate?: string, endDate?: string) {
    const params = new URLSearchParams({
      merchant_id: merchantId,
      ...(startDate && { start_date: startDate }),
      ...(endDate && { end_date: endDate }),
    });

    const url = new URL(`/api/churn-survey/export?${params.toString()}`, API_BASE).toString();
    const response = await fetch(url);

    if (!response.ok) {
      throw new Error(`Export failed: ${response.statusText}`);
    }

    return response.blob();
  },

  async getResponsesByReason(merchantId: string, reason: string) {
    return fetchApi(
      `/api/churn-survey/responses-by-reason?merchant_id=${merchantId}&reason=${encodeURIComponent(reason)}`,
      { method: 'GET' }
    );
  },
};
