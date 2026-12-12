document.addEventListener('DOMContentLoaded', () => {
  const savedOrdersList = document.getElementById('savedOrdersList');
  const savedOrdersMessage = document.getElementById('savedOrdersMessage');
  const lookupForm = document.getElementById('orderLookupForm');
  const lookupButton = document.getElementById('orderLookupButton');
  const lookupMessage = document.getElementById('orderLookupMessage');
  const lookupResult = document.getElementById('orderLookupResult');
  const storageKey = 'pepse-parts-tracked-orders';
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

  const setMessage = (element, text) => {
    element.textContent = text;
  };

  const makeOrderSummary = (order) => {
    const card = document.createElement('article');
    card.className = 'saved-order-card';
    const title = document.createElement('h3');
    title.textContent = `الطلب المرجعي ${order.reference}`;
    const fulfillment = document.createElement('p');
    fulfillment.textContent =
      `طريقة الاستلام: ${order.fulfillmentMethod === 'pickup' ? 'استلام من المحل' : 'شحن'}`;
    const status = document.createElement('p');
    status.textContent = `حالة الطلب: ${statusLabels[order.status] || 'قيد التجهيز'}`;
    const payment = document.createElement('p');
    payment.textContent =
      `حالة الدفع: ${paymentStatusLabels[order.paymentStatus] || 'بانتظار تأكيد استلام المبلغ'}`;
    const total = document.createElement('p');
    total.textContent = `الإجمالي: ${Number(order.totalPrice).toLocaleString('en-EG')} جنيه`;
    const items = document.createElement('ul');
    order.items.forEach((item) => {
      const entry = document.createElement('li');
      entry.textContent = `${item.name} — الكمية: ${item.quantity}`;
      const itemChange = (order.modifications || [])
        .flatMap((change) => change.changes || [])
        .find((change) => change.name === item.name);
      if (itemChange) {
        entry.textContent += ' ✦ تم تعديله';
      }
      items.append(entry);
    });
    card.append(title, fulfillment, status, payment, total, items);
    if (order.modifications?.length) {
      const modificationNotice = document.createElement('p');
      modificationNotice.className = 'order-modification-notice';
      modificationNotice.textContent =
        order.modificationNote
          ? `تم تعديل الفاتورة ✦ ${order.modificationNote}`
          : 'تم تعديل الفاتورة ✦ راجع الأصناف والكمية والسعر المحدثة.';
      card.append(modificationNotice);
    }
    if (order.paymentNoticeWhatsAppUrl) {
      const paymentNotice = document.createElement('a');
      paymentNotice.className = 'btn btn-secondary';
      paymentNotice.href = order.paymentNoticeWhatsAppUrl;
      paymentNotice.target = '_blank';
      paymentNotice.rel = 'noopener noreferrer';
      paymentNotice.textContent = 'أبلغ عن التحويل عبر واتساب';
      const note = document.createElement('p');
      note.textContent =
        'إرسال الإشعار لا يؤكد الدفع؛ تؤكد الإدارة الاستلام بعد مراجعة التحويل.';
      card.append(paymentNotice, note);
    }
    return card;
  };

  const loadSavedOrders = async () => {
    let savedOrders;
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || '[]');
      savedOrders = Array.isArray(parsed)
        ? parsed.filter((order) => order && /^[a-f0-9]{64}$/i.test(order.token))
        : [];
    } catch (error) {
      savedOrders = [];
    }

    if (!savedOrders.length) {
      setMessage(savedOrdersMessage, 'لا توجد طلبات محفوظة على هذا الجهاز بعد.');
      return;
    }

    savedOrdersMessage.textContent = 'الطلبات المحفوظة تُتاح فقط من هذا المتصفح والجهاز.';
    for (const savedOrder of savedOrders) {
      const card = document.createElement('article');
      card.className = 'saved-order-card';
      const heading = document.createElement('h3');
      heading.textContent = `الطلب المرجعي ${savedOrder.orderReference || savedOrder.orderId}`;
      const status = document.createElement('p');
      status.textContent = 'جارٍ تحديث حالة الطلب...';
      const trackingLink = document.createElement('a');
      trackingLink.href = `track.html?token=${encodeURIComponent(savedOrder.token)}`;
      trackingLink.textContent = 'عرض تفاصيل الطلب';
      const removeButton = document.createElement('button');
      removeButton.type = 'button';
      removeButton.className = 'btn btn-secondary';
      removeButton.textContent = 'إزالة من هذا الجهاز';
      removeButton.addEventListener('click', () => {
        savedOrders = savedOrders.filter((order) => order.token !== savedOrder.token);
        localStorage.setItem(storageKey, JSON.stringify(savedOrders));
        card.remove();
        if (!savedOrdersList.children.length) {
          setMessage(savedOrdersMessage, 'لا توجد طلبات محفوظة على هذا الجهاز بعد.');
        }
      });
      card.append(heading, status, trackingLink, removeButton);
      savedOrdersList.append(card);
      try {
        const response = await fetch(`/api/orders/track/${savedOrder.token}`, {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'تعذر تحميل حالة الطلب.');
        }
        status.textContent =
          `حالة الطلب: ${statusLabels[data.order.status] || 'قيد التجهيز'} — ` +
          `الدفع: ${paymentStatusLabels[data.order.paymentStatus] || 'بانتظار التأكيد'}`;
      } catch (error) {
        status.textContent = 'تعذر تحديث الحالة؛ افتح تفاصيل الطلب وحاول مرة أخرى.';
      }
    }
  };

  const renderLookupResult = (order) => {
    lookupResult.replaceChildren(makeOrderSummary(order));
    if (order.hasShippingLabel) {
      const note = document.createElement('p');
      note.textContent = 'بوليصة الشحن متاحة من رابط المتابعة الخاص الذي وصلك عند تسجيل الطلب.';
      lookupResult.append(note);
    }
    lookupResult.hidden = false;
  };

  lookupForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!lookupForm.reportValidity()) return;
    lookupButton.disabled = true;
    lookupResult.hidden = true;
    setMessage(lookupMessage, 'جارٍ البحث عن الطلب...');
    try {
      const response = await fetch('/api/orders/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          orderReference: lookupForm.elements.orderReference.value.trim().toUpperCase(),
          phone: lookupForm.elements.phone.value.trim(),
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'تعذر البحث عن الطلب.');
      }
      renderLookupResult(data.order);
      setMessage(lookupMessage, '');
    } catch (error) {
      setMessage(lookupMessage, error.message || 'تعذر البحث عن الطلب.');
    } finally {
      lookupButton.disabled = false;
    }
  });

  loadSavedOrders();
});
