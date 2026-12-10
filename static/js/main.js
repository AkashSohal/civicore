/**
 * CIVICFIX AI - Main JavaScript
 * Handles: scroll reveal, stat counter, geolocation,
 * image preview/removal, form validation helpers, copy ID.
 */

document.addEventListener('DOMContentLoaded', function () {
    initRevealOnScroll();
    initStatCounters();
    initGeolocation();
    initImageUpload();
    initReportFormValidation();
    initCopyComplaintId();
    initCategoryFromQuery();
});

/* ------------------------------
   Scroll reveal animation
------------------------------ */
function initRevealOnScroll() {
    const elements = document.querySelectorAll('.reveal');
    if (!elements.length) return;

    // If IntersectionObserver is not supported, just show everything.
    if (!('IntersectionObserver' in window)) {
        elements.forEach(el => el.classList.add('visible'));
        return;
    }

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.classList.add('visible');
                observer.unobserve(entry.target); // animate once
            }
        });
    }, { threshold: 0.12 });

    elements.forEach(el => observer.observe(el));
}

/* ------------------------------
   Animated stat counters
------------------------------ */
function initStatCounters() {
    const counters = document.querySelectorAll('.stat-number[data-target]');
    if (!counters.length) return;

    const animateCounter = (el) => {
        const target = parseInt(el.getAttribute('data-target'), 10) || 0;
        const duration = 1200; // ms
        const startTime = performance.now();

        const update = (currentTime) => {
            const elapsed = currentTime - startTime;
            const progress = Math.min(elapsed / duration, 1);
            // Ease-out effect
            const eased = 1 - Math.pow(1 - progress, 3);
            const value = Math.floor(eased * target);
            el.textContent = value.toLocaleString();

            if (progress < 1) {
                requestAnimationFrame(update);
            } else {
                el.textContent = target.toLocaleString();
            }
        };

        requestAnimationFrame(update);
    };

    if (!('IntersectionObserver' in window)) {
        counters.forEach(animateCounter);
        return;
    }

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                animateCounter(entry.target);
                observer.unobserve(entry.target);
            }
        });
    }, { threshold: 0.4 });

    counters.forEach(counter => observer.observe(counter));
}

/* ------------------------------
   Geolocation (Report page)
------------------------------ */
function initGeolocation() {
    const btn = document.getElementById('getLocationBtn');
    const latInput = document.getElementById('latitude');
    const lonInput = document.getElementById('longitude');
    const statusEl = document.getElementById('locationStatus');

    if (!btn || !latInput || !lonInput) return;

    const setStatus = (message, type) => {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.className = 'location-status ' + (type || '');
    };

    btn.addEventListener('click', function () {
        if (!navigator.geolocation) {
            setStatus('Geolocation is not supported by your browser. Please enter your location manually.', 'error');
            return;
        }

        setStatus('Getting your current location...', 'loading');
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin me-1"></i> Locating...';

        navigator.geolocation.getCurrentPosition(
            function (position) {
                const lat = position.coords.latitude.toFixed(6);
                const lon = position.coords.longitude.toFixed(6);
                latInput.value = lat;
                lonInput.value = lon;
                setStatus('Location captured successfully. Latitude and longitude have been filled in.', 'success');
                btn.disabled = false;
                btn.innerHTML = '<i class="fa-solid fa-location-crosshairs me-1"></i> Location Captured';
            },
            function (error) {
                let message = 'Unable to retrieve your location. Please enter it manually.';
                switch (error.code) {
                    case error.PERMISSION_DENIED:
                        message = 'Location permission was denied. You can still enter your area name manually.';
                        break;
                    case error.POSITION_UNAVAILABLE:
                        message = 'Location information is unavailable. Please enter it manually.';
                        break;
                    case error.TIMEOUT:
                        message = 'Location request timed out. Please try again or enter manually.';
                        break;
                }
                setStatus(message, 'error');
                btn.disabled = false;
                btn.innerHTML = '<i class="fa-solid fa-crosshairs me-1"></i> Try Again';
            },
            {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 0
            }
        );
    });
}

/* ------------------------------
   Image upload: preview + remove
   (Report page)
------------------------------ */
function initImageUpload() {
    const photoInput = document.getElementById('photoInput');     // "Choose from device"
    const cameraInput = document.getElementById('cameraInput');   // "Capture photo"
    const realInput = document.getElementById('photos');          // actual input submitted
    const previewContainer = document.getElementById('previewContainer');
    const photoCount = document.getElementById('photoCount');
    const photoError = document.getElementById('photoError');

    if (!realInput || !previewContainer) return;

    const MAX_FILES = 5;
    const MAX_SIZE = 5 * 1024 * 1024; // 5 MB
    const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp'];

    // This array holds the files the user has selected
    let selectedFiles = [];

    function showError(msg) {
        if (photoError) photoError.textContent = msg;
    }

    function clearError() {
        if (photoError) photoError.textContent = '';
    }

    function updateCount() {
        if (photoCount) {
            photoCount.textContent = selectedFiles.length + ' / ' + MAX_FILES + ' photos selected';
        }
    }

    function syncRealInput() {
        // Create a DataTransfer to set the real input's files
        const dt = new DataTransfer();
        selectedFiles.forEach(file => dt.items.add(file));
        realInput.files = dt.files;
    }

    function renderPreviews() {
        previewContainer.innerHTML = '';

        selectedFiles.forEach((file, index) => {
            const item = document.createElement('div');
            item.className = 'preview-item';

            const img = document.createElement('img');
            img.alt = 'Preview ' + (index + 1);

            // Read the file to show a preview
            const reader = new FileReader();
            reader.onload = function (e) {
                img.src = e.target.result;
            };
            reader.readAsDataURL(file);

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'preview-remove';
            removeBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
            removeBtn.title = 'Remove image';
            removeBtn.addEventListener('click', function () {
                removeFile(index);
            });

            const name = document.createElement('span');
            name.className = 'preview-name';
            name.textContent = file.name;
            name.title = file.name;

            item.appendChild(img);
            item.appendChild(removeBtn);
            item.appendChild(name);
            previewContainer.appendChild(item);
        });

        updateCount();
        syncRealInput();
    }

    function removeFile(index) {
        selectedFiles.splice(index, 1);
        clearError();
        renderPreviews();
    }

    function getExtension(filename) {
        const parts = filename.toLowerCase().split('.');
        return parts.length > 1 ? parts.pop() : '';
    }

    function addFiles(fileList) {
        clearError();
        const incoming = Array.from(fileList || []);

        if (incoming.length === 0) return;

        for (const file of incoming) {
            if (selectedFiles.length >= MAX_FILES) {
                showError('You can upload a maximum of ' + MAX_FILES + ' photos.');
                break;
            }

            const ext = getExtension(file.name);
            const typeOk = ALLOWED_TYPES.includes(file.type) || ALLOWED_EXTS.includes(ext);
            if (!typeOk) {
                showError('"' + file.name + '" is not a supported format. Use JPG, JPEG, PNG, or WEBP.');
                continue;
            }

            if (file.size > MAX_SIZE) {
                showError('"' + file.name + '" is larger than 5 MB. Please choose a smaller image.');
                continue;
            }

            // Avoid obvious duplicates (same name + size)
            const isDuplicate = selectedFiles.some(
                f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified
            );
            if (isDuplicate) {
                continue;
            }

            selectedFiles.push(file);
        }

        renderPreviews();
    }

    // Handle "Choose from Device"
    if (photoInput) {
        photoInput.addEventListener('change', function () {
            addFiles(photoInput.files);
            photoInput.value = ''; // reset so same file can be picked again if removed
        });
    }

    // Handle "Capture Photo" (mobile camera)
    if (cameraInput) {
        cameraInput.addEventListener('change', function () {
            addFiles(cameraInput.files);
            cameraInput.value = '';
        });
    }

    // Also handle direct changes to the real input (safety)
    realInput.addEventListener('change', function () {
        // If someone interacts with it directly, rebuild the list
        selectedFiles = [];
        addFiles(realInput.files);
    });
}

/* ------------------------------
   Basic client-side validation
------------------------------ */
function initReportFormValidation() {
    const form = document.getElementById('reportForm');
    if (!form) return;

    const mobileInput = document.getElementById('mobile_number');
    const mobileError = document.getElementById('mobileError');
    if (mobileInput) {
        mobileInput.addEventListener('input', function () {
            mobileInput.classList.remove('is-invalid');
            mobileInput.setCustomValidity('');
            if (mobileError) mobileError.textContent = '';
        });
    }

    form.addEventListener('submit', function (e) {
        if (mobileInput) {
            const mobile = mobileInput.value.trim();
            if (mobile !== '' && !/^[0-9]{10}$/.test(mobile)) {
                mobileInput.setCustomValidity('Please enter a valid 10-digit mobile number.');
                mobileInput.classList.add('is-invalid');
                if (mobileError) {
                    mobileError.textContent = 'Please enter a valid 10-digit mobile number, or leave it blank.';
                }
            } else {
                mobileInput.setCustomValidity('');
                mobileInput.classList.remove('is-invalid');
                if (mobileError) mobileError.textContent = '';
            }
        }

        // Let the browser do basic HTML5 validation first
        if (!form.checkValidity()) {
            e.preventDefault();
            e.stopPropagation();
            form.classList.add('was-validated');

            // Scroll to the first invalid field
            const firstInvalid = form.querySelector(':invalid');
            if (firstInvalid) {
                firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
                firstInvalid.focus({ preventScroll: true });
            }
            return;
        }

        // Disable submit button to prevent double submissions
        const submitBtn = document.getElementById('submitBtn');
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin me-2"></i>Submitting...';
        }
    });
}

/* ------------------------------
   Copy complaint ID (Success page)
------------------------------ */
function initCopyComplaintId() {
    const btn = document.getElementById('copyIdBtn');
    const feedback = document.getElementById('copyFeedback');
    if (!btn) return;

    btn.addEventListener('click', async function () {
        const id = btn.getAttribute('data-id');
        if (!id) return;

        try {
            await navigator.clipboard.writeText(id);
            if (feedback) feedback.textContent = 'Complaint ID copied to clipboard.';
            btn.innerHTML = '<i class="fa-solid fa-check me-1"></i> Copied!';
            setTimeout(() => {
                btn.innerHTML = '<i class="fa-regular fa-copy me-1"></i> Copy ID';
                if (feedback) feedback.textContent = '';
            }, 2000);
        } catch (err) {
            // Fallback for older browsers
            const temp = document.createElement('input');
            temp.value = id;
            document.body.appendChild(temp);
            temp.select();
            try {
                document.execCommand('copy');
                if (feedback) feedback.textContent = 'Complaint ID copied to clipboard.';
            } catch (e) {
                if (feedback) feedback.textContent = 'Could not copy automatically. Please copy it manually.';
            }
            document.body.removeChild(temp);
        }
    });
}

/* ------------------------------
   Pre-select category from query
   e.g. /report?category=Pothole
------------------------------ */
function initCategoryFromQuery() {
    const categorySelect = document.getElementById('category');
    if (!categorySelect) return;

    // Don't override if the form was re-rendered with a value (e.g., after validation error)
    if (categorySelect.value) return;

    const params = new URLSearchParams(window.location.search);
    const category = params.get('category');
    if (!category) return;

    // Try to match an option value (case-insensitive)
    const options = Array.from(categorySelect.options);
    const match = options.find(opt => opt.value.toLowerCase() === category.toLowerCase());
    if (match) {
        categorySelect.value = match.value;
    }
}
