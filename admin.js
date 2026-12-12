document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('adminLogin');
  const usernameInput = document.getElementById('adminUsername');
  const passwordInput = document.getElementById('adminPassword');
  const activationForm = document.getElementById('activateAccountForm');
  const activationUsername = document.getElementById('activateUsername');
  const activationTokenInput = document.getElementById('activationToken');
  const activationPasswordInput = document.getElementById('activationPassword');
  const activationStatus = document.getElementById('activationStatus');
  const statusElement = document.getElementById('adminStatus');
  const ordersTable = document.getElementById('ordersTable');
  const ordersBody = document.getElementById('ordersBody');
  const refreshButton = document.getElementById('refreshOrders');
  const changePasswordPanel = document.getElementById('changePasswordPanel');
  const changePasswordForm = document.getElementById('changePasswordForm');
  const newStaffPasswordInput = document.getElementById('newStaffPassword');
  const changePasswordStatus = document.getElementById('changePasswordStatus');
  const userManagementPanel = document.getElementById('userManagementPanel');
  const staffUserForm = document.getElementById('staffUserForm');
  const newStaffUsernameInput = document.getElementById('newStaffUsername');
  const userManagementStatus = document.getElementById('userManagementStatus');
  const staffUserList = document.getElementById('staffUserList');
  const setupCodePanel = document.getElementById('setupCodePanel');
  const setupCodeDisplay = document.getElementById('setupCodeDisplay');
  const copySetupCodeButton = document.getElementById('copySetupCode');
  const catalogUploadPanel = document.getElementById('catalogUploadPanel');
  const catalogUploadForm = document.getElementById('catalogUploadForm');
  const catalogUploadFile = document.getElementById('catalogUploadFile');
  const catalogFileName = document.getElementById('catalogFileName');
  const catalogUploadStatus = document.getElementById('catalogUploadStatus');
  const catalogProductEditPanel = document.getElementById('catalogProductEditPanel');
  const catalogProductSearch = document.getElementById('catalogProductSearch');
  const catalogProductStatus = document.getElementById('catalogProductStatus');
  const catalogProductList = document.getElementById('catalogProductList');
  const couponManagementPanel = document.getElementById('couponManagementPanel');
  const couponForm = document.getElementById('couponForm');
  const couponCodeInput = document.getElementById('couponCode');
  const couponDiscountTypeInput = document.getElementById('couponDiscountType');
  const couponDiscountValueInput = document.getElementById('couponDiscountValue');
  const couponMinSubtotalInput = document.getElementById('couponMinSubtotal');
  const couponProductSearchInput = document.getElementById('couponProductSearch');
  const couponSelectedProducts = document.getElementById('couponSelectedProducts');
  const couponProductChoices = document.getElementById('couponProductChoices');
  const couponMinProductQuantityInput = document.getElementById('couponMinProductQuantity');
  const couponValueLabel = document.getElementById('couponValueLabel');
  const couponFormStatus = document.getElementById('couponFormStatus');
  const couponList = document.getElementById('couponList');
  const cancelCouponEditButton = document.getElementById('cancelCouponEdit');
  let authorization = '';
  let editingCouponId = null;
  let couponsCache = [];
  let catalogProductsCache = [];
  let couponProductsCache = [];
  let selectedCouponProducts = new Set();
  let knownCatalogOrderIds = null;
  let dashboardAutoRefreshTimer = null;
  let currentUser = null;
  const permissionLabels = {
    orders: 'الطلبات والرسائل',
    order_updates: 'تحديث الطلبات والفواتير',
    catalog: 'الكتالوج والأسعار والكميات',
    coupons: 'الكوبونات',
  };
  const ordersPermissionInput = staffUserForm.querySelector('input[value="orders"]');
  const orderUpdatesPermissionInput = staffUserForm.querySelector('input[value="order_updates"]');

  const playOrderAlert = () => {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      const context = new AudioContext();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.18);
      oscillator.addEventListener('ended', () => context.close());
    } catch (error) {
      console.warn('Order alert sound could not be played:', error);
    }
  };

  const notifyNewCatalogOrders = (orders) => {
    const catalogIds = new Set(
      orders.filter((order) => order.type === 'catalog_order').map((order) => order.id)
    );
    if (knownCatalogOrderIds === null) {
      knownCatalogOrderIds = catalogIds;
      return;
    }
    const newOrders = orders.filter((order) =>
      order.type === 'catalog_order' && !knownCatalogOrderIds.has(order.id)
    );
    knownCatalogOrderIds = catalogIds;
    if (!newOrders.length) return;
    const newest = newOrders[0];
    const message = `طلب جديد مرجعه ${newest.reference || newest.id} من ${newest.shop_name}`;
    playOrderAlert();
    statusElement.textContent = message;
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification('طلب جديد في PEPSE PARTS', {
        body: message,
        icon: 'WhatsApp%20Image%202026-10-11%20at%202.39.20%20PM.jpeg',
        tag: `pepse-order-${newest.id}`,
      });
    }
  };

  const statusLabels = {
    new: 'جديد',
    confirmed: 'تم التأكيد',
    shipped: 'تم الشحن',
    cancelled: 'ملغي',
  };
  const fulfillmentStatusLabels = {
    preparing: 'قيد التجهيز',
    ready: 'تم التجهيز',
    shipped: 'تم الشحن',
    cancelled: 'ملغي',
  };
  const paymentMethodLabels = {
    cash_on_delivery: 'الدفع عند الاستلام',
    instapay: 'إنستا باي يدوي',
    wallet_transfer: 'تحويل محفظة',
  };
  const paymentStatusLabels = {
    unpaid: 'بانتظار تأكيد استلام المبلغ',
    paid: 'تم تأكيد استلام المبلغ',
  };

  const encodeBasicCredentials = (username, password) => {
    const bytes = new TextEncoder().encode(`${username}:${password}`);
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return `Basic ${btoa(binary)}`;
  };

  const normalizeWhatsAppNumber = (phone) => {
    let digits = String(phone || '').replace(/[٠-٩]/g, (digit) =>
      String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
    ).replace(/[^\d]/g, '');
    if (/^01\d{9}$/.test(digits)) digits = `20${digits.slice(1)}`;
    if (/^20\d{10}$/.test(digits)) return digits;
    return '';
  };

  const apiRequest = async (url, options = {}) => {
    const isFormData = options.body instanceof FormData;
    const response = await fetch(url, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: authorization,
        ...(!isFormData && options.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      if (response.status === 401) authorization = '';
      throw new Error(data.error || 'تعذر إكمال العملية.');
    }
    return data;
  };

  const loadLoginUsers = async () => {
    const response = await fetch('/api/admin/login-users', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.success) {
      throw new Error(data.error || 'تعذر تحميل أسماء المستخدمين.');
    }
    const selectedUsername = usernameInput.value || 'admin';
    usernameInput.replaceChildren();
    activationUsername.replaceChildren(new Option('اختر اسم المستخدم', ''));
    data.users.forEach((user) => {
      usernameInput.add(new Option(user.username, user.username));
      if (user.username !== 'admin') {
        activationUsername.add(new Option(user.username, user.username));
      }
    });
    if (Array.from(usernameInput.options).some((option) => option.value === selectedUsername)) {
      usernameInput.value = selectedUsername;
    }
  };

  const showSetupToken = (token, username) => {
    setupCodeDisplay.value = token;
    setupCodePanel.hidden = false;
    userManagementStatus.textContent =
      `أرسل رمز التفعيل للعامل ${username} بشكل خاص. الرمز صالح لمدة 24 ساعة ويُستخدم مرة واحدة.`;
  };

  const hasPermission = (permission) => currentUser &&
    (currentUser.role === 'admin' || currentUser.permissions.includes(permission));

  const downloadAdminFile = async (url, fileName) => {
    const response = await fetch(url, { headers: { Authorization: authorization } });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || 'تعذر تحميل الملف.');
    }
    const objectUrl = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(objectUrl);
  };

  const makeCell = (content) => {
    const cell = document.createElement('td');
    if (content instanceof Node) cell.append(content);
    else cell.textContent = content;
    return cell;
  };

  const formatPrice = (value) => `${Number(value).toLocaleString('en-EG')} جنيه`;

  const updateCouponValueConstraints = () => {
    const isPercentage = couponDiscountTypeInput.value === 'percentage';
    couponValueLabel.textContent = isPercentage ? 'نسبة الخصم (%)' : 'قيمة الخصم (جنيه)';
    if (isPercentage) {
      couponDiscountValueInput.max = '100';
    } else {
      couponDiscountValueInput.removeAttribute('max');
    }
  };

  const resetCouponForm = () => {
    editingCouponId = null;
    couponForm.reset();
    selectedCouponProducts = new Set();
    renderCouponProductChoices();
    couponForm.querySelector('button[type="submit"]').textContent = 'إضافة القسيمة';
    cancelCouponEditButton.hidden = true;
    updateCouponValueConstraints();
  };

  const renderCouponProductChoices = () => {
    const query = couponProductSearchInput.value.trim().toLocaleLowerCase('ar');
    const matches = couponProductsCache.filter((product) =>
      product.name.toLocaleLowerCase('ar').includes(query)
    ).slice(0, 60);
    couponProductChoices.replaceChildren();
    matches.forEach((product) => {
      const label = document.createElement('label');
      label.className = 'coupon-product-choice';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = product.name;
      checkbox.checked = selectedCouponProducts.has(product.name);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          if (selectedCouponProducts.size >= 50) {
            checkbox.checked = false;
            couponFormStatus.textContent = 'يمكن اختيار 50 منتجًا كحد أقصى لشرط القسيمة.';
            return;
          }
          selectedCouponProducts.add(product.name);
        } else {
          selectedCouponProducts.delete(product.name);
        }
        renderCouponProductChoices();
      });
      const name = document.createElement('span');
      name.textContent = product.name;
      label.append(checkbox, name);
      couponProductChoices.append(label);
    });

    couponSelectedProducts.replaceChildren();
    const selectedNames = [...selectedCouponProducts];
    if (!selectedNames.length) {
      couponSelectedProducts.textContent = 'لم يتم اختيار منتجات.';
    } else {
      const summary = document.createElement('small');
      summary.textContent = `المنتجات المختارة (${selectedNames.length}):`;
      couponSelectedProducts.append(summary);
      selectedNames.forEach((productName) => {
        const chip = document.createElement('span');
        chip.className = 'coupon-selected-product';
        const label = document.createElement('span');
        label.textContent = productName;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '×';
        remove.setAttribute('aria-label', `إزالة ${productName} من شرط القسيمة`);
        remove.addEventListener('click', () => {
          selectedCouponProducts.delete(productName);
          renderCouponProductChoices();
        });
        chip.append(label, remove);
        couponSelectedProducts.append(chip);
      });
    }

    if (!couponProductsCache.length) {
      couponProductChoices.textContent = 'جارٍ تحميل المنتجات...';
    } else if (!matches.length) {
      couponProductChoices.textContent = 'لا توجد منتجات مطابقة لبحثك.';
    } else if (couponProductsCache.length > 60 && !query) {
      const more = document.createElement('small');
      more.className = 'coupon-product-limit-note';
      more.textContent = 'اعرض المنتجات بالبحث عن اسمها.';
      couponProductChoices.append(more);
    }
  };

  const loadCouponProducts = async () => {
    const response = await fetch('/api/catalog', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !data.success || !Array.isArray(data.products)) {
      throw new Error(data.error || 'تعذر تحميل قائمة المنتجات للقسائم.');
    }
    couponProductsCache = data.products;
    renderCouponProductChoices();
  };

  const describeCouponConditions = (coupon) => {
    const conditions = [];
    if (Number.isFinite(coupon.min_subtotal) && coupon.min_subtotal > 0) {
      conditions.push(`فاتورة من ${formatPrice(coupon.min_subtotal)}`);
    }
    if (Number.isSafeInteger(coupon.min_product_quantity) &&
      coupon.min_product_quantity > 0 && coupon.product_names.length) {
      conditions.push(
        `${coupon.min_product_quantity} قطعة من المنتجات المختارة (${coupon.product_names.length})`
      );
    }
    if (conditions.length === 2) return `ينطبق الخصم عند ${conditions[0]} أو ${conditions[1]}`;
    return conditions.length ? `شرط القسيمة: ${conditions[0]}` : 'بدون شروط إضافية';
  };

  const renderCoupons = (coupons) => {
    couponsCache = coupons;
    couponList.replaceChildren();
    coupons.forEach((coupon) => {
      const item = document.createElement('article');
      item.className = 'coupon-list-item';

      const info = document.createElement('div');
      info.className = 'coupon-list-info';
      const code = document.createElement('strong');
      code.textContent = coupon.code;
      const discount = document.createElement('small');
      discount.textContent = coupon.discount_type === 'percentage'
        ? `خصم ${coupon.discount_value}% من قيمة الأصناف`
        : `خصم ${formatPrice(coupon.discount_value)} من قيمة الأصناف`;
      const conditions = document.createElement('small');
      conditions.textContent = describeCouponConditions(coupon);
      const status = document.createElement('span');
      status.className = `coupon-list-status ${coupon.active ? 'is-active' : 'is-inactive'}`;
      status.textContent = coupon.active ? 'مفعّلة' : 'متوقفة';
      info.append(code, discount, conditions, status);

      const actions = document.createElement('div');
      actions.className = 'coupon-list-actions';
      [
        { action: 'edit', label: 'تعديل', className: 'btn btn-secondary' },
        {
          action: 'toggle',
          label: coupon.active ? 'إيقاف' : 'تفعيل',
          className: 'btn btn-secondary',
        },
        { action: 'delete', label: 'حذف', className: 'btn btn-danger' },
      ].forEach(({ action, label, className }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = className;
        button.dataset.couponAction = action;
        button.dataset.couponId = String(coupon.id);
        button.textContent = label;
        actions.append(button);
      });

      item.append(info, actions);
      couponList.append(item);
    });
  };

  const loadCoupons = async () => {
    couponFormStatus.textContent = 'جارٍ تحميل القسائم...';
    if (!couponProductsCache.length) await loadCouponProducts();
    const { coupons } = await apiRequest('/api/admin/coupons');
    renderCoupons(coupons);
    couponFormStatus.textContent = coupons.length
      ? `عدد القسائم: ${coupons.length}.`
      : 'لا توجد قسائم مضافة حتى الآن.';
  };

  const renderCatalogProducts = () => {
    catalogProductList.replaceChildren();
    const query = catalogProductSearch.value.trim().toLocaleLowerCase('ar');
    if (query.length < 2) {
      catalogProductStatus.textContent = 'اكتب حرفين أو أكثر لعرض الأصناف المطابقة.';
      return;
    }

    const matches = catalogProductsCache.filter((product) =>
      product.name.toLocaleLowerCase('ar').includes(query)
    ).slice(0, 40);
    if (matches.length === 0) {
      catalogProductStatus.textContent = 'لم يتم العثور على أصناف مطابقة.';
      return;
    }

    catalogProductStatus.textContent = `نتائج البحث: ${matches.length}${matches.length === 40 ? ' (أول 40 نتيجة)' : ''}.`;
    matches.forEach((product) => {
      const form = document.createElement('form');
      form.className = 'catalog-product-edit-row';
      const name = document.createElement('strong');
      name.textContent = product.name;
      const priceLabel = document.createElement('label');
      priceLabel.textContent = 'السعر النهائي (جنيه)';
      const priceInput = document.createElement('input');
      priceInput.type = 'number';
      priceInput.min = '0.01';
      priceInput.step = '0.01';
      priceInput.value = String(product.price);
      priceInput.required = true;
      priceLabel.append(priceInput);
      const quantityLabel = document.createElement('label');
      quantityLabel.textContent = 'الكمية بالمخزون';
      const quantityInput = document.createElement('input');
      quantityInput.type = 'number';
      quantityInput.min = '0';
      quantityInput.max = '1000000';
      quantityInput.step = '1';
      quantityInput.value = String(product.stockQuantity);
      quantityInput.required = true;
      quantityLabel.append(quantityInput);
      const saveButton = document.createElement('button');
      saveButton.type = 'submit';
      saveButton.className = 'btn btn-primary';
      saveButton.textContent = 'حفظ التعديل';
      form.append(name, priceLabel, quantityLabel, saveButton);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const price = priceInput.valueAsNumber;
        const stockQuantity = quantityInput.valueAsNumber;
        if (!Number.isFinite(price) || price <= 0 ||
          !Number.isSafeInteger(stockQuantity) || stockQuantity < 0) {
          catalogProductStatus.textContent = 'أدخل سعرًا موجبًا وكمية صحيحة لا تقل عن صفر.';
          return;
        }
        saveButton.disabled = true;
        catalogProductStatus.textContent = `جارٍ حفظ تعديل ${product.name}...`;
        try {
          const result = await apiRequest('/api/admin/catalog/product', {
            method: 'PATCH',
            body: JSON.stringify({ name: product.name, price, stockQuantity }),
          });
          Object.assign(product, result.product);
          catalogProductStatus.textContent = `تم حفظ السعر والكمية الجديدة للصنف ${product.name}.`;
        } catch (error) {
          catalogProductStatus.textContent = error.message;
        } finally {
          saveButton.disabled = false;
        }
      });
      catalogProductList.append(form);
    });
  };

  const loadCatalogProducts = async () => {
    catalogProductStatus.textContent = 'جارٍ تحميل أصناف الكتالوج...';
    const { products } = await apiRequest('/api/admin/catalog/products');
    catalogProductsCache = products;
    renderCatalogProducts();
  };

  const loadStaffUsers = async () => {
    const { users } = await apiRequest('/api/admin/users');
    staffUserList.replaceChildren();
    users.forEach((user) => {
      const row = document.createElement('article');
      row.className = 'staff-user-row';
      const summary = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = user.username;
      const info = document.createElement('p');
      const permissions = user.permissions.map((permission) => permissionLabels[permission] || permission);
      info.textContent = `${user.activated ? 'الحساب مفعّل' : 'بانتظار تفعيل الحساب'} — ` +
        `${permissions.join('، ') || 'لا توجد صلاحيات إدارية'}`;
      summary.append(name, info);

      const actions = document.createElement('div');
      actions.className = 'staff-user-actions';
      const inviteButton = document.createElement('button');
      inviteButton.type = 'button';
      inviteButton.className = 'btn btn-secondary';
      inviteButton.textContent = user.activated ? 'إعادة ضبط كلمة المرور' : 'إصدار رمز تفعيل جديد';
      inviteButton.dataset.userAction = 'invite';
      inviteButton.dataset.username = user.username;
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'btn btn-secondary';
      deleteButton.textContent = 'حذف المستخدم';
      deleteButton.dataset.userAction = 'delete';
      deleteButton.dataset.username = user.username;
      actions.append(inviteButton, deleteButton);
      row.append(summary, actions);
      staffUserList.append(row);
    });
  };

  const loadOrders = async () => {
    statusElement.textContent = 'جارٍ تحميل الطلبات...';
    const { orders } = await apiRequest('/api/admin/orders');
    const canUpdateOrders = currentUser &&
      (currentUser.role === 'admin' || currentUser.permissions.includes('order_updates'));
    notifyNewCatalogOrders(orders);
    ordersBody.replaceChildren();

    orders.forEach((order) => {
      const row = document.createElement('tr');
      const isCatalogOrder = order.type === 'catalog_order';
      const orderDate = new Date(order.created_at).toLocaleString('ar-EG');
      row.append(makeCell(`#${order.id}${order.reference ? `\nمرجع الطلب: ${order.reference}` : ''}\n${orderDate}`));
      row.append(makeCell(order.type === 'catalog_order' ? 'طلب كتالوج' : order.request_type || 'رسالة'));
      const deliveryDetails = order.type !== 'catalog_order'
        ? ''
        : order.fulfillment_method === 'pickup'
          ? '\nطريقة الاستلام: استلام من المحل\nعنوان الاستلام: العتبة - شارع محمد علي، عمارة أبو الجوخ، الدور الثالث'
          : order.fulfillment_method === 'shipping'
            ? `\nطريقة الاستلام: شحن\nشركة الشحن: ${order.shipping_company || 'لم تُحدد'}\n` +
              `الشحن إلى: ${order.delivery_governorate || ''}\n${order.delivery_address || ''}` +
              (order.delivery_landmark ? `\nعلامة مميزة: ${order.delivery_landmark}` : '')
            : order.delivery_governorate
              ? `\nالشحن إلى: ${order.delivery_governorate}\n${order.delivery_address || ''}` +
                (order.delivery_landmark ? `\nعلامة مميزة: ${order.delivery_landmark}` : '')
              : '';
      row.append(makeCell(`${order.shop_name}\n${order.phone}${deliveryDetails}`));

      const details = document.createElement('div');
      if (order.items.length > 0) {
        const list = document.createElement('ul');
        list.className = 'admin-items';
        order.items.forEach((item) => {
          const entry = document.createElement('li');
          const unitPrice = Number.isFinite(item.unitPrice)
            ? ` — سعر القطعة: ${item.unitPrice} جنيه`
            : '';
          entry.textContent = `${item.name} — الكمية: ${item.quantity}${unitPrice}`;
          list.append(entry);
        });
        details.append(list);
        const note = document.createElement('small');
        note.textContent = order.coupon_code
          ? `قسيمة الشراء: ${order.coupon_code}`
          : order.details;
        details.append(note);
        if (order.total_price !== null && order.total_price !== undefined) {
          const subtotal = order.items.reduce(
            (total, item) => total + (Number(item.unitPrice) || 0) * item.quantity,
            0
          );
          const totals = document.createElement('small');
          totals.textContent =
            `المجموع: ${formatPrice(subtotal)} | الخصم: ${formatPrice(order.discount_amount || 0)} | ` +
            `الإجمالي: ${formatPrice(order.total_price)}`;
          details.append(totals);
        }
      } else {
        details.textContent = order.details;
      }
      let editForm = null;
      if (isCatalogOrder && canUpdateOrders) {
        editForm = document.createElement('form');
        editForm.className = 'admin-invoice-edit';
        editForm.hidden = true;
        const editTitle = document.createElement('strong');
        editTitle.textContent = 'تعديل الفاتورة';
        editForm.append(editTitle);
        const itemInputs = new Map();
        order.items.forEach((item) => {
          const row = document.createElement('label');
          row.className = 'admin-invoice-item';
          row.textContent = item.name;
          const quantityInput = document.createElement('input');
          quantityInput.type = 'number';
          quantityInput.min = '1';
          quantityInput.max = '9999';
          quantityInput.step = '1';
          quantityInput.value = String(item.quantity);
          quantityInput.setAttribute('aria-label', `كمية ${item.name}`);
          const priceInput = document.createElement('input');
          priceInput.type = 'number';
          priceInput.min = '0.01';
          priceInput.max = '10000000';
          priceInput.step = '0.01';
          priceInput.value = String(item.unitPrice);
          priceInput.setAttribute('aria-label', `سعر ${item.name}`);
          row.append(quantityInput, priceInput);
          itemInputs.set(item.name, { quantityInput, priceInput });
          editForm.append(row);
        });
        const noteLabel = document.createElement('label');
        noteLabel.className = 'admin-invoice-note';
        noteLabel.textContent = 'ملاحظة للعميل (اختياري)';
        const noteInput = document.createElement('textarea');
        noteInput.rows = 2;
        noteInput.maxLength = 500;
        noteInput.value = order.modification_note || '';
        noteLabel.append(noteInput);
        const saveEdit = document.createElement('button');
        saveEdit.type = 'submit';
        saveEdit.className = 'btn btn-primary';
        saveEdit.textContent = 'حفظ تعديل الفاتورة';
        editForm.append(noteLabel, saveEdit);
        editForm.addEventListener('submit', async (event) => {
          event.preventDefault();
          const items = order.items.map((item) => {
            const inputs = itemInputs.get(item.name);
            return {
              name: item.name,
              quantity: Number(inputs.quantityInput.value),
              unitPrice: Number(inputs.priceInput.value),
            };
          });
          if (items.some((item) => !Number.isSafeInteger(item.quantity) ||
            item.quantity < 1 || !Number.isFinite(item.unitPrice) || item.unitPrice <= 0)) {
            statusElement.textContent = 'أدخل كمية وسعرًا صالحين لكل صنف.';
            return;
          }
          saveEdit.disabled = true;
          try {
            await apiRequest(`/api/admin/orders/${order.id}`, {
              method: 'PATCH',
              body: JSON.stringify({
                items,
                modificationNote: noteInput.value.trim(),
              }),
            });
            await loadOrders();
            statusElement.textContent = `تم تعديل فاتورة الطلب المرجعي ${order.reference || order.id}.`;
          } catch (error) {
            statusElement.textContent = error.message;
          } finally {
            saveEdit.disabled = false;
          }
        });
        details.append(editForm);
      }
      row.append(makeCell(details));

      const paymentDetails = document.createElement('div');
      if (order.type === 'catalog_order') {
        const method = document.createElement('div');
        method.textContent = paymentMethodLabels[order.payment_method] || 'غير محدد';
        paymentDetails.append(method);
        if (canUpdateOrders) {
          const paymentStatus = document.createElement('select');
          paymentStatus.setAttribute('aria-label', `حالة دفع الطلب رقم ${order.id}`);
          Object.entries(paymentStatusLabels).forEach(([value, label]) => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            option.selected = (order.payment_status || 'unpaid') === value;
            paymentStatus.append(option);
          });
          paymentStatus.addEventListener('change', async () => {
            paymentStatus.disabled = true;
            try {
              await apiRequest(`/api/admin/orders/${order.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ paymentStatus: paymentStatus.value }),
              });
              order.payment_status = paymentStatus.value;
              statusElement.textContent = `تم تحديث تحصيل الطلب رقم ${order.id}.`;
            } catch (error) {
              paymentStatus.value = order.payment_status || 'unpaid';
              statusElement.textContent = error.message;
            } finally {
              paymentStatus.disabled = false;
            }
          });
          paymentDetails.append(paymentStatus);
        } else {
          const paymentStatus = document.createElement('div');
          paymentStatus.textContent = paymentStatusLabels[order.payment_status] || '—';
          paymentDetails.append(paymentStatus);
        }
      } else {
        paymentDetails.textContent = '—';
      }
      row.append(makeCell(paymentDetails));

      if (canUpdateOrders) {
        const status = document.createElement('select');
        const availableStatuses = isCatalogOrder
          ? Object.entries(fulfillmentStatusLabels).filter(([value]) =>
            order.fulfillment_method !== 'pickup' || value !== 'shipped'
          )
          : Object.entries(statusLabels);
        status.setAttribute('aria-label', `حالة الطلب رقم ${order.id}`);
        availableStatuses.forEach(([value, label]) => {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = label;
          option.selected = (isCatalogOrder ? order.fulfillment_status : order.status) === value;
          status.append(option);
        });
        status.addEventListener('change', async () => {
          status.disabled = true;
          const previousStatus = isCatalogOrder ? order.fulfillment_status : order.status;
          try {
            await apiRequest(`/api/admin/orders/${order.id}`, {
              method: 'PATCH',
              body: JSON.stringify(isCatalogOrder
                ? { fulfillmentStatus: status.value }
                : { status: status.value }),
            });
            if (isCatalogOrder) order.fulfillment_status = status.value;
            else order.status = status.value;
            statusElement.textContent = `تم تحديث حالة الطلب رقم ${order.id}.`;
          } catch (error) {
            status.value = previousStatus;
            statusElement.textContent = error.message;
          } finally {
            status.disabled = false;
          }
        });
        row.append(makeCell(status));
      } else {
        const orderStatus = isCatalogOrder
          ? fulfillmentStatusLabels[order.fulfillment_status] || 'قيد التجهيز'
          : statusLabels[order.status] || 'جديد';
        row.append(makeCell(orderStatus));
      }

      const actions = document.createElement('div');
      actions.className = 'admin-order-actions';
      if (order.phone) {
        const whatsappNumber = normalizeWhatsAppNumber(order.phone);
        if (whatsappNumber) {
          const whatsappButton = document.createElement('a');
          whatsappButton.className = 'btn btn-whatsapp';
          const fulfillmentStatus = isCatalogOrder
            ? fulfillmentStatusLabels[order.fulfillment_status] || 'قيد التجهيز'
            : statusLabels[order.status] || 'جديد';
          const whatsappMessage = [
            `مرحبًا ${order.shop_name}،`,
            `بخصوص طلبكم برقم مرجعي ${order.reference || order.id}.`,
            `الحالة الحالية: ${fulfillmentStatus}.`,
            'نستطيع مساعدتك في متابعة أو تأكيد تفاصيل الطلب.',
          ].join('\n');
          whatsappButton.href =
            `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(whatsappMessage)}`;
          whatsappButton.target = '_blank';
          whatsappButton.rel = 'noopener noreferrer';
          whatsappButton.textContent = 'تواصل واتساب';
          actions.append(whatsappButton);
        }
      }
      if (isCatalogOrder && canUpdateOrders) {
        const editButton = document.createElement('button');
        editButton.type = 'button';
        editButton.className = 'btn btn-secondary';
        editButton.textContent = 'تعديل الفاتورة';
        editButton.addEventListener('click', () => {
          editForm.hidden = !editForm.hidden;
          editButton.textContent = editForm.hidden ? 'تعديل الفاتورة' : 'إغلاق التعديل';
        });
        actions.append(editButton);
      }
      const copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'btn btn-secondary';
      copyButton.textContent = 'نسخ الطلب المنسق';
      copyButton.addEventListener('click', async () => {
        const fulfillmentStatus = isCatalogOrder
          ? fulfillmentStatusLabels[order.fulfillment_status] || 'قيد التجهيز'
          : statusLabels[order.status] || 'جديد';
        const paymentStatus = paymentStatusLabels[order.payment_status] || '—';
        const formattedOrder = [
          `طلب رقم: ${order.id}`,
          `التاريخ: ${orderDate}`,
          `النوع: ${order.type === 'catalog_order' ? 'طلب كتالوج' : order.request_type || 'رسالة'}`,
          `العميل: ${order.shop_name}`,
          `الهاتف: ${order.phone}`,
          deliveryDetails.trim(),
          ...(order.items || []).map((item, index) =>
            `${index + 1}. ${item.name} | الكمية: ${item.quantity} | سعر القطعة: ${item.unitPrice} جنيه`
          ),
          `تفاصيل: ${order.details}`,
          order.total_price === null || order.total_price === undefined
            ? ''
            : `الإجمالي: ${formatPrice(order.total_price)}`,
          `الدفع: ${paymentMethodLabels[order.payment_method] || '—'} | ${paymentStatus}`,
          `الحالة: ${fulfillmentStatus}`,
        ].filter(Boolean).join('\n');
        try {
          await navigator.clipboard.writeText(formattedOrder);
          statusElement.textContent = `تم نسخ الطلب رقم ${order.id} بصيغة مرتبة.`;
        } catch (error) {
          statusElement.textContent = 'تعذر النسخ تلقائيًا؛ تحقق من صلاحية الحافظة في المتصفح.';
        }
      });
      actions.append(copyButton);

      if (canUpdateOrders && isCatalogOrder && order.fulfillment_method === 'shipping') {
        const uploadLabel = document.createElement('label');
        uploadLabel.className = 'admin-label-upload';
        uploadLabel.textContent = 'اختيار صورة البوليصة';
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = 'image/*';
        fileInput.setAttribute('capture', 'environment');
        fileInput.setAttribute('aria-label', `صورة بوليصة الطلب رقم ${order.id}`);
        uploadLabel.append(fileInput);
        const uploadButton = document.createElement('button');
        uploadButton.type = 'button';
        uploadButton.className = 'btn btn-secondary';
        uploadButton.textContent = order.has_shipping_label ? 'استبدال البوليصة' : 'رفع البوليصة';
        uploadButton.addEventListener('click', async () => {
          const file = fileInput.files[0];
          if (!file) {
            statusElement.textContent = 'اختر صورة البوليصة من الجهاز أو التقطها بالكاميرا.';
            return;
          }
          const formData = new FormData();
          formData.append('label', file);
          uploadButton.disabled = true;
          try {
            await apiRequest(`/api/admin/orders/${order.id}/label`, {
              method: 'POST',
              body: formData,
            });
            await loadOrders();
            statusElement.textContent = `تم حفظ بوليصة الطلب رقم ${order.id} وإتاحتها للعميل.`;
          } catch (error) {
            statusElement.textContent = error.message;
          } finally {
            uploadButton.disabled = false;
          }
        });
        actions.append(uploadLabel, uploadButton);

        if (order.has_shipping_label) {
          const downloadButton = document.createElement('button');
          downloadButton.type = 'button';
          downloadButton.className = 'btn btn-secondary';
          downloadButton.textContent = 'تحميل البوليصة';
          downloadButton.addEventListener('click', async () => {
            downloadButton.disabled = true;
            try {
              await downloadAdminFile(
                `/api/admin/orders/${order.id}/label`,
                `order-${order.id}-label`
              );
            } catch (error) {
              statusElement.textContent = error.message;
            } finally {
              downloadButton.disabled = false;
            }
          });
          actions.append(downloadButton);
        }
      }
      row.append(makeCell(actions));
      ordersBody.append(row);
    });

    ordersTable.hidden = orders.length === 0;
    statusElement.textContent = orders.length
      ? `عدد الطلبات والرسائل المعروضة: ${orders.length} (حتى آخر 300 سجل).`
      : 'لا توجد طلبات أو رسائل محفوظة حتى الآن.';
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    authorization = encodeBasicCredentials(usernameInput.value.trim(), passwordInput.value);
    try {
      const { user } = await apiRequest('/api/admin/session');
      currentUser = user;
      passwordInput.value = '';
      const isAdmin = currentUser.role === 'admin';
      const permissions = new Set(currentUser.permissions);
      const canViewOrders = isAdmin || permissions.has('orders');
      const canManageCatalog = isAdmin || permissions.has('catalog');
      const canManageCoupons = isAdmin || permissions.has('coupons');
      refreshButton.hidden = !canViewOrders && !canManageCatalog;
      changePasswordPanel.hidden = false;
      userManagementPanel.hidden = !isAdmin;
      catalogUploadPanel.hidden = !canManageCatalog;
      catalogProductEditPanel.hidden = !canManageCatalog;
      couponManagementPanel.hidden = !canManageCoupons;
      if (canViewOrders) {
        await loadOrders();
      } else {
        ordersBody.replaceChildren();
        ordersTable.hidden = true;
        statusElement.textContent = `أهلًا ${currentUser.username}. لا توجد صلاحية عرض الطلبات لهذا الحساب.`;
      }
      if (canViewOrders && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      if (!dashboardAutoRefreshTimer) {
        dashboardAutoRefreshTimer = window.setInterval(async () => {
          if (!authorization) return;
          try {
            if (hasPermission('orders')) await loadOrders();
            if (hasPermission('catalog')) await loadCatalogProducts();
          } catch (error) {
            statusElement.textContent = error.message;
          }
        }, 15000);
      }
      if (canManageCoupons) {
        try {
          await loadCoupons();
        } catch (error) {
          couponFormStatus.textContent = error.message;
        }
      }
      if (canManageCatalog) {
        try {
          await loadCatalogProducts();
        } catch (error) {
          catalogProductStatus.textContent = error.message;
        }
      }
      if (isAdmin) {
        try {
          await loadStaffUsers();
          await loadLoginUsers();
        } catch (error) {
          userManagementStatus.textContent = error.message;
        }
      }
    } catch (error) {
      currentUser = null;
      authorization = '';
      ordersTable.hidden = true;
      ordersBody.replaceChildren();
      refreshButton.hidden = true;
      changePasswordPanel.hidden = true;
      userManagementPanel.hidden = true;
      catalogUploadPanel.hidden = true;
      catalogProductEditPanel.hidden = true;
      couponManagementPanel.hidden = true;
      statusElement.textContent = error.message;
    }
  });

  activationForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const activatedUsername = activationUsername.value;
    activationStatus.textContent = 'جارٍ تفعيل الحساب...';
    const submitButton = activationForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      const response = await fetch('/api/admin/users/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: activationUsername.value,
          setupToken: activationTokenInput.value.trim(),
          password: activationPasswordInput.value,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'تعذر تفعيل الحساب.');
      }
      activationForm.reset();
      activationStatus.textContent = data.message;
      await loadLoginUsers();
      usernameInput.value = activatedUsername;
    } catch (error) {
      activationStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  changePasswordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = newStaffPasswordInput.value;
    const submitButton = changePasswordForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    changePasswordStatus.textContent = 'جارٍ تحديث كلمة المرور...';
    try {
      await apiRequest('/api/admin/me/password', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      authorization = encodeBasicCredentials(currentUser.username, password);
      newStaffPasswordInput.value = '';
      changePasswordStatus.textContent = 'تم تغيير كلمة المرور بنجاح.';
    } catch (error) {
      changePasswordStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  staffUserForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const permissions = Array.from(
      staffUserForm.querySelectorAll('input[name="staffPermission"]:checked'),
      (input) => input.value
    );
    const submitButton = staffUserForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    setupCodePanel.hidden = true;
    userManagementStatus.textContent = 'جارٍ إضافة المستخدم...';
    try {
      const data = await apiRequest('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: newStaffUsernameInput.value.trim(),
          permissions,
        }),
      });
      staffUserForm.reset();
      await loadStaffUsers();
      await loadLoginUsers();
      showSetupToken(data.setupToken, data.user.username);
    } catch (error) {
      userManagementStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  copySetupCodeButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(setupCodeDisplay.value);
      userManagementStatus.textContent = 'تم نسخ رمز التفعيل. أرسله للعامل بشكل خاص.';
    } catch (error) {
      userManagementStatus.textContent = 'تعذر النسخ تلقائيًا؛ انسخ الرمز يدويًا.';
    }
  });

  orderUpdatesPermissionInput.addEventListener('change', () => {
    if (orderUpdatesPermissionInput.checked) ordersPermissionInput.checked = true;
  });
  ordersPermissionInput.addEventListener('change', () => {
    if (!ordersPermissionInput.checked) orderUpdatesPermissionInput.checked = false;
  });

  staffUserList.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-user-action]');
    if (!button) return;
    const username = button.dataset.username;
    const action = button.dataset.userAction;
    if (!username || !['invite', 'delete'].includes(action)) return;
    if (action === 'delete' && !window.confirm(`هل تريد حذف حساب ${username}؟`)) return;
    if (action === 'invite' &&
      !window.confirm(`سيتم إيقاف كلمة المرور الحالية لحساب ${username} وإصدار رمز جديد. متابعة؟`)) {
      return;
    }

    button.disabled = true;
    try {
      if (action === 'invite') {
        const data = await apiRequest(`/api/admin/users/${encodeURIComponent(username)}/invite`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        showSetupToken(data.setupToken, username);
        await loadStaffUsers();
      } else {
        await apiRequest(`/api/admin/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
        setupCodePanel.hidden = true;
        userManagementStatus.textContent = `تم حذف حساب ${username}.`;
        await loadStaffUsers();
        await loadLoginUsers();
      }
    } catch (error) {
      userManagementStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  catalogUploadFile.addEventListener('change', () => {
    catalogFileName.textContent = catalogUploadFile.files[0]?.name || 'لم يتم اختيار ملف بعد';
    catalogUploadStatus.textContent = '';
  });

  couponDiscountTypeInput.addEventListener('change', updateCouponValueConstraints);
  couponProductSearchInput.addEventListener('input', renderCouponProductChoices);

  couponForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const discountValue = couponDiscountValueInput.valueAsNumber;
    if (!Number.isFinite(discountValue) || discountValue <= 0 ||
      (couponDiscountTypeInput.value === 'percentage' && discountValue > 100)) {
      couponFormStatus.textContent = couponDiscountTypeInput.value === 'percentage'
        ? 'نسبة الخصم يجب أن تكون أكبر من صفر ولا تتجاوز 100%.'
        : 'قيمة الخصم يجب أن تكون أكبر من صفر.';
      return;
    }

    const submitButton = couponForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    const isEditing = editingCouponId !== null;
    couponFormStatus.textContent = isEditing
      ? 'جارٍ تحديث القسيمة...'
      : 'جارٍ إضافة القسيمة...';
    try {
      const couponData = {
        code: couponCodeInput.value.trim(),
        discountType: couponDiscountTypeInput.value,
        discountValue,
        minSubtotal: couponMinSubtotalInput.value.trim()
          ? couponMinSubtotalInput.valueAsNumber
          : null,
        minProductQuantity: couponMinProductQuantityInput.value.trim()
          ? couponMinProductQuantityInput.valueAsNumber
          : null,
        productNames: [...selectedCouponProducts],
      };
      await apiRequest(
        editingCouponId ? `/api/admin/coupons/${editingCouponId}` : '/api/admin/coupons',
        {
          method: editingCouponId ? 'PUT' : 'POST',
          body: JSON.stringify(couponData),
        }
      );
      resetCouponForm();
      await loadCoupons();
      couponFormStatus.textContent = isEditing
        ? 'القسيمة اتحدثت بنجاح.'
        : 'تمت إضافة القسيمة بنجاح.';
    } catch (error) {
      couponFormStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  cancelCouponEditButton.addEventListener('click', () => {
    resetCouponForm();
    couponFormStatus.textContent = 'تم إلغاء التعديل.';
  });

  couponList.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-coupon-action]');
    if (!button) return;
    const couponId = Number(button.dataset.couponId);
    const couponAction = button.dataset.couponAction;
    const coupon = couponsCache.find((item) => item.id === couponId);
    if (!Number.isSafeInteger(couponId) || !coupon) return;

    if (couponAction === 'edit') {
      editingCouponId = couponId;
      couponCodeInput.value = coupon.code;
      couponDiscountTypeInput.value = coupon.discount_type;
      updateCouponValueConstraints();
      couponDiscountValueInput.value = String(coupon.discount_value);
      couponMinSubtotalInput.value = coupon.min_subtotal === null
        ? ''
        : String(coupon.min_subtotal);
      couponMinProductQuantityInput.value = coupon.min_product_quantity === null
        ? ''
        : String(coupon.min_product_quantity);
      selectedCouponProducts = new Set(coupon.product_names || []);
      couponProductSearchInput.value = '';
      renderCouponProductChoices();
      couponForm.querySelector('button[type="submit"]').textContent = 'حفظ التعديلات';
      cancelCouponEditButton.hidden = false;
      couponFormStatus.textContent = `تعديل القسيمة ${coupon.code}.`;
      couponCodeInput.focus();
      return;
    }

    if (couponAction === 'delete' &&
      !window.confirm(`هل تريد حذف القسيمة ${coupon.code}؟`)) {
      return;
    }

    button.disabled = true;
    try {
      if (couponAction === 'toggle') {
        const active = !coupon.active;
        await apiRequest(`/api/admin/coupons/${couponId}`, {
          method: 'PATCH',
          body: JSON.stringify({ active }),
        });
        couponFormStatus.textContent = active ? 'تم تفعيل القسيمة.' : 'تم إيقاف القسيمة.';
      } else if (couponAction === 'delete') {
        await apiRequest(`/api/admin/coupons/${couponId}`, { method: 'DELETE' });
        if (editingCouponId === couponId) resetCouponForm();
        couponFormStatus.textContent = 'تم حذف القسيمة.';
      } else {
        return;
      }
      await loadCoupons();
    } catch (error) {
      couponFormStatus.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  catalogUploadForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = catalogUploadFile.files[0];
    if (!file) {
      catalogUploadStatus.textContent = 'اختر ملف Excel أولًا.';
      return;
    }
    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      catalogUploadStatus.textContent = 'يجب اختيار ملف بصيغة XLSX.';
      return;
    }

    const submitButton = catalogUploadForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    catalogUploadStatus.textContent = 'جارٍ التحقق من الملف وحفظ نسخة احتياطية وتطبيق الكتالوج...';
    const formData = new FormData();
    formData.append('catalog', file);
    try {
      const data = await apiRequest('/api/admin/catalog/upload', {
        method: 'POST',
        body: formData,
      });
      catalogUploadStatus.textContent =
        `${data.message} عدد الأصناف المتاحة الآن: ${data.productCount}. النسخة الاحتياطية: ${data.backupName}`;
      catalogUploadFile.value = '';
      catalogFileName.textContent = 'لم يتم اختيار ملف بعد';
      if (hasPermission('orders')) await loadOrders();
      await loadCatalogProducts();
    } catch (error) {
      catalogUploadStatus.textContent = error.message;
    } finally {
      submitButton.disabled = false;
    }
  });

  refreshButton.addEventListener('click', async () => {
    refreshButton.disabled = true;
    try {
      if (hasPermission('orders')) await loadOrders();
      if (hasPermission('catalog')) await loadCatalogProducts();
    } catch (error) {
      statusElement.textContent = error.message;
    } finally {
      refreshButton.disabled = false;
    }
  });

  catalogProductSearch.addEventListener('input', renderCatalogProducts);
  updateCouponValueConstraints();
  loadLoginUsers().catch((error) => {
    activationStatus.textContent = error.message;
  });
});
