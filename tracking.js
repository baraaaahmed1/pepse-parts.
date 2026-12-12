document.addEventListener('DOMContentLoaded', async () => {
  const message = document.getElementById('trackingMessage');
  const refreshButton = document.getElementById('refreshTrackingButton');
  const token = new URLSearchParams(window.location.search).get('token') || '';
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    message.textContent = 'رابط المتابعة غير صالح. افتح الرابط الذي وصلك بعد تسجيل الطلب.';
    return;
  }

  const formatPrice = (value) => `${Number(value).toLocaleString('en-EG')} جنيه`;
  const statusLabels = {
    preparing: 'قيد التجهيز',
    ready: 'تم التجهيز',
    shipped: 'تم الشحن',
    cancelled: 'ملغي',
  };
  const paymentStatusLabels = {
    unpaid: 'بانتظار تأكيد استلام المبلغ',
    paid: 'تم تأكيد استلام المبلغ',
  };

  let loading = false;
  const loadTracking = async (isRefresh = false) => {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    refreshButton.hidden = false;
    if (isRefresh) message.textContent = 'جارٍ تحديث حالة الطلب...';
    try {
      const response = await fetch(`/api/orders/track/${token}`, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'تعذر تحميل حالة الطلب.');
      }

      const order = data.order;
      document.getElementById('trackingOrderId').textContent = order.reference;
      document.getElementById('trackingOrderStatus').textContent =
        statusLabels[order.status] || 'قيد التجهيز';
      document.getElementById('trackingPaymentStatus').textContent =
        paymentStatusLabels[order.paymentStatus] || 'بانتظار تأكيد استلام المبلغ';
      document.getElementById('trackingFulfillment').textContent =
        order.fulfillmentMethod === 'pickup' ? 'استلام من المحل' : 'شحن';
      document.getElementById('trackingCreatedAt').textContent =
        new Date(order.createdAt).toLocaleString('ar-EG');
      const updatedAtRow = document.getElementById('trackingUpdatedAtRow');
      updatedAtRow.hidden = !order.statusUpdatedAt;
      if (order.statusUpdatedAt) {
        document.getElementById('trackingUpdatedAt').textContent =
          new Date(order.statusUpdatedAt).toLocaleString('ar-EG');
      }
      const shippingCompanyRow = document.getElementById('trackingShippingCompanyRow');
      shippingCompanyRow.hidden = !order.shippingCompany;
      if (order.shippingCompany) {
        document.getElementById('trackingShippingCompany').textContent = order.shippingCompany;
      }

      const itemsList = document.getElementById('trackingItems');
      itemsList.replaceChildren();
      order.items.forEach((item) => {
        const entry = document.createElement('li');
        entry.textContent = `${item.name} — الكمية: ${item.quantity}`;
        const latestChanges = (order.modifications || []).flatMap((change) => change.changes || []);
        const itemChange = latestChanges.find((change) => change.name === item.name);
        if (itemChange) {
          const marker = document.createElement('strong');
          marker.className = 'order-modification-marker';
          marker.textContent = ' ✦ تم تعديله';
          entry.append(marker);
        }
        itemsList.append(entry);
      });
      const modificationNotice = document.getElementById('orderModificationNotice');
      if (order.modifications?.length) {
        modificationNotice.hidden = false;
        modificationNotice.textContent =
          order.modificationNote
            ? `تم تعديل الفاتورة ✦ ${order.modificationNote}`
            : 'تم تعديل الفاتورة ✦ راجع الأصناف والكمية والسعر المحدثة.';
      } else {
        modificationNotice.hidden = true;
      }
      document.getElementById('trackingTotal').textContent = formatPrice(order.totalPrice);

      const labelLink = document.getElementById('shippingLabelLink');
      if (order.hasShippingLabel && order.shippingLabelUrl) {
        labelLink.href = order.shippingLabelUrl;
        labelLink.hidden = false;
      } else {
        labelLink.hidden = true;
      }
      const paymentNoticeLink = document.getElementById('paymentNoticeLink');
      const paymentNoticeHint = document.getElementById('paymentNoticeHint');
      const canReportWalletTransfer =
        order.paymentStatus === 'unpaid' &&
        order.paymentMethod === 'wallet_transfer' &&
        order.paymentNoticeWhatsAppUrl;
      paymentNoticeLink.hidden = !canReportWalletTransfer;
      paymentNoticeHint.hidden = !canReportWalletTransfer;
      if (canReportWalletTransfer) {
        paymentNoticeLink.href = order.paymentNoticeWhatsAppUrl;
      }
      document.getElementById('trackingDetails').hidden = false;
      message.textContent = '';
    } catch (error) {
      message.textContent = error.message || 'تعذر تحميل حالة الطلب الآن.';
    } finally {
      loading = false;
      refreshButton.disabled = false;
    }
  };

  refreshButton.addEventListener('click', () => loadTracking(true));
  await loadTracking();
  window.setInterval(() => loadTracking(true), 30000);
});
